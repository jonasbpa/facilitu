import ipaddress
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

import firewall


HOST = Path(__file__).parent
ADMIN = ipaddress.IPv4Network("203.0.113.0/24")


class FirewallTest(unittest.TestCase):
    def test_refuses_to_lock_out_the_current_session(self):
        inside, outside = ipaddress.ip_address("203.0.113.9"), ipaddress.ip_address("198.51.100.9")
        firewall.guard(ADMIN, [22, 2222], (inside, 2222))
        firewall.guard(ADMIN, [22], None)
        for session, peers in (((inside, 2222), ()), ((outside, 22), ()), (None, [outside])):
            with self.assertRaises(SystemExit):
                firewall.guard(ADMIN, [22], session, peers)

    def test_opens_every_ssh_port_to_the_administrator_only(self):
        lines = firewall.rules(ADMIN, [22, 2222])["iptables"]
        accepting = [line for line in lines if "--dports 22,2222" in line]
        self.assertEqual(accepting, [
            "-A FACILITU_INPUT -s 203.0.113.0/24 -p tcp -m multiport --dports 22,2222 -j ACCEPT",
            "-A FACILITU_INPUT -p tcp -m multiport --dports 22,2222 -j FACILITU_SUPPORT",
        ])

    def test_ssh_on_a_web_port_stays_with_the_administrator(self):
        lines = firewall.rules(ADMIN, [22, 443])["iptables"]
        self.assertIn("-A FACILITU_INPUT -p tcp -m multiport --dports 80 -j ACCEPT", lines)
        self.assertEqual([line for line in lines if "443" in line and "ACCEPT" in line], [
            "-A FACILITU_INPUT -s 203.0.113.0/24 -p tcp -m multiport --dports 22,443 -j ACCEPT",
        ])
        served = firewall.rules(ADMIN, [22, 443], [443])["iptables"]
        self.assertIn("-A FACILITU_INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT", served)
        self.assertFalse(any("443" in line for line in firewall.rules(ADMIN, [443])["ip6tables"]))
        self.assertFalse(any("multiport" in line for line in firewall.rules(ADMIN, [80, 443])["ip6tables"]))

    def test_without_an_address_or_a_port_ssh_is_closed_to_everyone(self):
        for allowed, ports in ((None, [2222]), (ADMIN, []), (None, [])):
            lines = firewall.rules(allowed, ports)["iptables"]
            accepting = [line for line in lines if line.endswith("ACCEPT")]
            self.assertEqual(accepting, ["-A FACILITU_INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT"])

    def test_both_families_close_what_they_do_not_name(self):
        for lines in firewall.rules(ADMIN, [22]).values():
            self.assertEqual([line for line in lines if "FACILITU_INPUT" in line][-1], "-A FACILITU_INPUT -j REJECT")
            self.assertTrue(any(f"--uid-owner {firewall.SUPPORT_UID}" in line for line in lines))

    def test_takes_the_rules_back_when_the_address_cannot_be_saved(self):
        loaded = []
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(firewall, "saved_rules", return_value=[]), \
                patch.object(firewall, "has_ipv6", return_value=True), \
                patch.object(firewall, "run", lambda args, stdin=None: "--test" in args or loaded.append((args[0], stdin))), \
                patch.object(firewall.os, "replace", side_effect=OSError):
            with self.assertRaises(OSError):
                firewall.apply(Path(folder), ADMIN, [22], False, {"adminNetwork": str(ADMIN)}, changed=True)
            self.assertEqual(list(Path(folder).iterdir()), [])
        self.assertEqual([tool for tool, _ in loaded], ["iptables-restore", "ip6tables-restore"] * 2)
        self.assertEqual([lines for _, lines in loaded[2:]], [firewall.undo([])] * 2)

    def test_finds_every_way_to_sign_in_with_a_password(self):
        def accepts(password="no", keyboard="no", methods="any"):
            return firewall.accepts_passwords(f"port 22\npasswordauthentication {password}\n"
                                              f"kbdinteractiveauthentication {keyboard}\nauthenticationmethods {methods}\n")
        self.assertFalse(accepts())
        self.assertTrue(accepts(password="yes"))
        self.assertTrue(accepts(keyboard="yes"))
        self.assertTrue(accepts(password="yes", methods="publickey,password password"))
        self.assertTrue(accepts(keyboard="yes", methods="keyboard-interactive:pam"))
        self.assertFalse(accepts(password="yes", keyboard="yes", methods="publickey,password"))
        self.assertFalse(accepts(keyboard="yes", methods="password"))

    def test_puts_its_jumps_first_once(self):
        ours = ["-A INPUT -j FACILITU_INPUT", "-A OUTPUT -j FACILITU_OUTPUT"]
        self.assertEqual(firewall.jump_changes(ours), [])
        self.assertEqual(firewall.jump_changes(["-A INPUT -j OTHER", *ours]),
                         ["-D INPUT -j FACILITU_INPUT", "-I INPUT 1 -j FACILITU_INPUT"])


class HostFilesTest(unittest.TestCase):
    def test_the_launcher_and_the_release_name_the_same_version(self):
        launcher = (HOST / "facilitu-host").read_text(encoding="utf-8")
        files = json.loads((HOST / "host-files.json").read_text())
        self.assertEqual(int(re.search(r"^export FACILITU_HOST_FILES=(\d+)$", launcher, re.MULTILINE)[1]), files["version"])
        self.assertLessEqual(files["required"], files["version"])

    def test_the_support_account_uses_the_blocked_id(self):
        support = (HOST / "support.sh").read_text(encoding="utf-8")
        self.assertIn(f"\nuid={firewall.SUPPORT_UID}\n", support)
