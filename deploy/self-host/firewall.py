"""Host firewall of a Facilitu server: web for everyone, SSH for the administration network.

Each address family changes in one transaction, and a failure in the second one undoes the first.
"""

import argparse
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys


WEB_PORTS = (80, 443)
INPUT, OUTPUT, SUPPORT = "FACILITU_INPUT", "FACILITU_OUTPUT", "FACILITU_SUPPORT"
JUMPS = (("INPUT", INPUT), ("OUTPUT", OUTPUT))
# support.sh creates the support account with this id. Services inside containers use low ids.
SUPPORT_UID = 50000


def run(args, stdin=None):
    return subprocess.run(args, check=True, capture_output=True, text=True, input=stdin, timeout=60).stdout


def network(value):
    try:
        parsed = ipaddress.IPv4Network(value, strict=True)
    except ValueError:
        sys.exit("Use an IPv4 address or network for the administrator, such as 203.0.113.7/32.")
    if parsed.prefixlen == 0:
        sys.exit("Restrict SSH to an administrator address or trusted network.")
    return parsed


def ssh_ports(root):
    """Every port SSH answers on, or the last known ones when they cannot be read now."""
    saved = root / "ssh-ports.json"
    ports = set()
    try:
        # sshd refuses to print its configuration without this directory, which appears late in the boot.
        Path("/run/sshd").mkdir(mode=0o755, exist_ok=True)
        for line in run(["sshd", "-T"]).splitlines():
            if match := re.fullmatch(r"port (\d+)|listenaddress .*:(\d+)", line.strip()):
                ports.add(int(match[1] or match[2]))
        listening = run(["systemctl", "show", "ssh.socket", "-p", "Listen", "-p", "ActiveState", "-p", "UnitFileState"])
        if "ActiveState=active" in listening or "UnitFileState=enabled" in listening:
            ports.update(int(port) for port in re.findall(r":(\d+) \(Stream\)", listening))
        if not ports:
            raise ValueError("unknown_ssh_port")
    except (OSError, ValueError, subprocess.SubprocessError):
        try:
            ports.update(json.loads(saved.read_text()))
        except (OSError, ValueError):
            sys.exit("The SSH port could not be read, so the firewall was left as it was. Check: sshd -T")
    if len(ports) > 15:
        sys.exit("SSH listens on too many ports for one firewall rule.")
    return sorted(ports)


def accepts_passwords(settings):
    """Whether these settings, as sshd -T prints them, let someone in with a password alone."""
    values = dict(line.lower().split(" ", 1) for line in settings.splitlines() if " " in line)
    ways = {"password": values.get("passwordauthentication") == "yes",
            "keyboard-interactive": values.get("kbdinteractiveauthentication") == "yes"}
    methods = values.get("authenticationmethods", "any").strip()
    if methods == "any":
        return any(ways.values())
    # Each list names every step of one way in, such as publickey,password.
    return any(all(ways.get(step.split(":")[0]) for step in way.split(",")) for way in methods.split())


def sign_in_warning(allowed):
    """What to say when the person who installs could sign in with a password, or nothing."""
    # The settings can differ by user and address.
    source = f"user={os.environ.get('SUDO_USER') or 'root'},host=admin,addr={allowed.network_address}"
    try:
        if not accepts_passwords(run(["sshd", "-T", "-C", source])):
            return ""
    except (OSError, subprocess.SubprocessError):
        return "WARNING: the SSH settings could not be read. Check if SSH accepts passwords: sudo sshd -T"
    return """
WARNING: SSH on this server accepts passwords. The firewall limits SSH to the administration
address, but without its rules anyone could try to guess one. Nothing was changed.
To accept only keys, first check that you sign in with a key, then run:
  sudo sh -c 'printf "PasswordAuthentication no\\nKbdInteractiveAuthentication no\\n" >/etc/ssh/sshd_config.d/00-keys-only.conf'
  sudo sh -c 'sshd -t && systemctl try-reload-or-restart ssh'
Test a new connection before closing this one. Passwords keep working on the provider's console.
"""


def web_conflict(ports):
    """What to say when SSH uses a port of the website, or nothing."""
    shared = " and ".join(str(port) for port in ports if port in WEB_PORTS)
    return shared and f"SSH uses port {shared}, which the website needs. Move SSH to another port."


def answers(port):
    """What listens on this port of the server now: "web", "ssh" or None."""
    try:
        with socket.create_connection(("127.0.0.1", port), 3) as connection:
            connection.settimeout(3)
            # sshd speaks first. A web server answers this even on its HTTPS port.
            connection.sendall(b"GET / HTTP/1.0\r\n\r\n")
            start = connection.recv(5)
    except OSError:
        return None
    return {b"HTTP/": "web", b"SSH-2": "ssh"}.get(start)


def current_session():
    """Address and port of the SSH connection this command runs in. sudo hides it from the environment."""
    pid = os.getppid()
    while pid > 1:
        try:
            environment = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
            parent = int(Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()[1])
        except (OSError, ValueError):
            return None
        for item in environment:
            if item.startswith(b"SSH_CONNECTION="):
                client, _, _, port = item.decode().partition("=")[2].split()
                return address(client), int(port)
        pid = parent
    return None


def address(value):
    parsed = ipaddress.ip_address(value.strip("[]").split("%")[0])
    return getattr(parsed, "ipv4_mapped", None) or parsed


def guard(allowed, ports, session, peers=()):
    """Refuses rules that would lock out the person who is connected right now."""
    if session:
        client, port = session
        if port not in ports:
            sys.exit(f"This SSH connection uses port {port}, but the SSH configuration names "
                     f"{', '.join(map(str, ports))}. Apply the SSH configuration first.")
        if allowed and client not in allowed:
            sys.exit(f"This SSH connection comes from {client}, outside {allowed}. "
                     "Check the administrator address.")
    elif peers and not any(peer in allowed for peer in peers):
        sys.exit("No current SSH connection comes from the administration network. Check the administrator address.")


def connected_peers(ports):
    query = "( " + " or ".join(f"sport = :{port}" for port in ports) + " )"
    lines = run(["ss", "-Htn", "state", "established", query]).splitlines()
    return [address(line.split()[-1].rpartition(":")[0]) for line in lines if line.strip()]


def rules(allowed, ports, served=()):
    """The family's rules. SSH is IPv4 only, because the administration network is.

    Without a network or a port, nobody reaches SSH. `served` are the ports where the website answers.
    """
    listed = ",".join(map(str, ports))
    # A port that SSH names is open to everyone only while the website is what answers there.
    public = ",".join(str(port) for port in WEB_PORTS if port not in ports or port in served)
    established = f"-A {INPUT} -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN"
    web = [f"-A {INPUT} -p tcp -m multiport --dports {public} -j ACCEPT"] if public else []
    ssh = [
        f"-A {INPUT} -s {allowed} -p tcp -m multiport --dports {listed} -j ACCEPT",
        f"-A {INPUT} -p tcp -m multiport --dports {listed} -j {SUPPORT}",
    ] if allowed and ports else []
    support = f"-A {OUTPUT} -m owner --uid-owner {SUPPORT_UID} -m conntrack ! --ctstate ESTABLISHED,RELATED -j REJECT"
    return {
        "iptables": [
            f"-A {INPUT} -i lo -j RETURN", established, *web, *ssh,
            f"-A {INPUT} -p icmp -j RETURN",
            f"-A {INPUT} -p udp --sport 67 --dport 68 -j RETURN",
            f"-A {INPUT} -j REJECT", support,
        ],
        "ip6tables": [
            f"-A {INPUT} -i lo -j RETURN", established, *web,
            f"-A {INPUT} -p ipv6-icmp -j RETURN",
            f"-A {INPUT} -p udp --dport 546 -j RETURN",
            f"-A {INPUT} -j REJECT", support,
        ],
    }


def saved_rules(tool):
    return [line for line in run([f"{tool}-save", "-t", "filter"]).splitlines() if line.startswith(("-A ", ":"))]


def jump_changes(current):
    """Puts our jumps first in their chains, once, whatever other tools added since."""
    changes = []
    for parent, chain in JUMPS:
        existing = [line for line in current if line.startswith(f"-A {parent} ")]
        ours = f"-A {parent} -j {chain}"
        if existing[:1] == [ours] and existing.count(ours) == 1:
            continue
        changes += [f"-D {parent} -j {chain}"] * existing.count(ours) + [f"-I {parent} 1 -j {chain}"]
    return changes


def transaction(lines):
    return "\n".join(["*filter", *lines, "COMMIT", ""])


def undo(current):
    """Brings our chains back to an earlier state. Unused chains stay empty and unreachable."""
    kept = [line for line in current if line.startswith((f"-A {INPUT} ", f"-A {OUTPUT} "))]
    drops = [f"-D {parent} -j {chain}" for parent, chain in JUMPS if f"-A {parent} -j {chain}" not in current]
    return transaction([f":{INPUT} - [0:0]", f":{OUTPUT} - [0:0]", *kept, *drops])


def has_ipv6():
    return Path("/proc/net/if_inet6").exists()


def families(allowed, ports, served):
    return [(tool, lines) for tool, lines in rules(allowed, ports, served).items() if tool == "iptables" or has_ipv6()]


def plan(tool, lines, booted):
    """The transaction that loads one family's rules, and the one that takes it back."""
    current = saved_rules(tool)
    chains = [f":{INPUT} - [0:0]", f":{OUTPUT} - [0:0]"]
    # Declaring a chain empties it: support access survives a refresh, never a boot.
    if tool == "iptables" and (booted or not any(line.startswith(f":{SUPPORT} ") for line in current)):
        chains.append(f":{SUPPORT} - [0:0]")
    return transaction([*chains, *lines, *jump_changes(current)]), undo(current)


def apply(root, allowed, ports, booted, config, changed=False, served=()):
    """Loads the rules, and saves a changed configuration with them, or changes neither."""
    planned = [(tool, *plan(tool, lines, booted)) for tool, lines in families(allowed, ports, served)]
    for tool, wanted, _ in planned:
        run([f"{tool}-restore", "-w", "10", "--noflush", "--test"], wanted)
    # A full disk stops here, before any rule changes.
    staged = stage_json(root / "config.json", config) if changed else None
    done = []
    try:
        for tool, wanted, before in planned:
            run([f"{tool}-restore", "-w", "10", "--noflush"], wanted)
            done.append((tool, before))
        if staged:
            os.replace(staged, root / "config.json")
    except BaseException:
        if staged:
            staged.unlink(missing_ok=True)
        for tool, before in done:
            run([f"{tool}-restore", "-w", "10", "--noflush"], before)
        raise
    try:
        # For a later run that cannot ask sshd or cannot read the configuration.
        for name, data in (("ssh-ports.json", ports), ("config.last.json", config)):
            os.replace(stage_json(root / name, data), root / name)
    except OSError as error:
        print(f"The recovery copies were not saved ({type(error).__name__}). Check the free disk space.", file=sys.stderr)


def stage_json(path, data):
    """Writes the new content beside the file, ready to take its place."""
    temporary = path.with_suffix(".new")
    try:
        temporary.write_text(json.dumps(data))
        temporary.chmod(0o600)
    except OSError:
        temporary.unlink(missing_ok=True)
        raise
    return temporary


def read_config(path):
    config = json.loads(path.read_text())
    if not isinstance(config, dict) or "timezone" not in config:
        raise ValueError("invalid_config")
    return config


def saved_network(root):
    """The saved administration network, from the copy when the configuration cannot say, or None."""
    for name in ("config.json", "config.last.json"):
        try:
            return network(read_config(root / name)["adminNetwork"])
        except (OSError, KeyError, TypeError, ValueError, SystemExit):
            pass
    return None


def close(root):
    """After a boot whose rules did not load there is nothing to keep, so whatever can be closed is.

    Each family loads by itself. SSH stays with the saved network, or with nobody when that is unknown.
    """
    allowed = saved_network(root)
    try:
        ports = ssh_ports(root)
    except SystemExit:
        ports = []
    failed, served = [], [port for port in WEB_PORTS if port in ports and answers(port) == "web"]
    for tool, lines in families(allowed, ports, served):
        try:
            run([f"{tool}-restore", "-w", "10", "--noflush"], plan(tool, lines, True)[0])
        except (OSError, subprocess.SubprocessError):
            failed.append(tool)
    if failed:
        return f"No rules at all: {', '.join(failed)}. Only the provider's firewall protects SSH there."
    return f"SSH accepts connections from {allowed if allowed and ports else 'no address'}, and the website stays open."


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("apply", "check", "set-admin", "passwords"))
    parser.add_argument("network", nargs="?")
    parser.add_argument("--root", type=Path, default=Path("/var/lib/facilitu"))
    options = parser.parse_args()
    if options.action == "passwords":
        if warning := sign_in_warning(network(options.network or "")):
            print(warning, file=sys.stderr)
        return
    if options.action == "check":
        allowed, ports = network(options.network or ""), ssh_ports(options.root)
        guard(allowed, ports, current_session(), connected_peers(ports))
        if conflict := web_conflict(ports):
            sys.exit(conflict)
        return
    config_path = options.root / "config.json"
    applied = Path("/run/facilitu-firewall.lock")
    booted = not applied.exists()
    with applied.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            try:
                config = read_config(config_path)
            except (OSError, ValueError):
                if options.action != "set-admin":
                    raise
                # Saving the new address repairs the file.
                config = read_config(options.root / "config.last.json")
            allowed = network(options.network or "" if options.action == "set-admin" else config["adminNetwork"])
            ports = ssh_ports(options.root)
            # From the provider's console there is no SSH session, which is the way back in.
            guard(allowed if options.action == "set-admin" else None, ports, current_session())
            if options.action == "set-admin":
                config["adminNetwork"] = str(allowed)
            shared = {port: answers(port) for port in WEB_PORTS if port in ports}
            served = [port for port, found in shared.items() if found == "web"]
            apply(options.root, allowed, ports, booted, config, options.action == "set-admin", served)
        except BaseException as error:
            if booted:
                applied.unlink()
                if options.action == "apply" and current_session() is None:
                    reason = error if isinstance(error, SystemExit) else type(error).__name__
                    sys.exit(f"The firewall rules did not load ({reason}). {close(options.root)} "
                             "Fix the cause, then run: sudo facilitu-host firewall")
            raise
        if served:
            print(f"The SSH settings also name port {' and '.join(map(str, served))}, where the website answers. "
                  "It stays open to everyone. Remove it from the SSH settings.", file=sys.stderr)
        if conflict := web_conflict([port for port in ports if port not in served]):
            print(f"{conflict} Until then only the administration address reaches it.", file=sys.stderr)
        # Nobody answers yet, as during a boot. The updater runs this again until someone does.
        undecided = None in shared.values()
        if undecided:
            applied.unlink()
        if options.action == "set-admin":
            print(f"SSH now accepts connections from {allowed}. Change the provider's firewall to match, "
                  "and test a second connection before closing this one.")
        elif undecided:
            sys.exit("Nothing answers on that port yet, so this is checked again in a minute.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"The firewall was left as it was ({type(error).__name__}).")
