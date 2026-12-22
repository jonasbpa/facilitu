#!/usr/bin/env bash
set -euo pipefail
admin=$(python3 -c 'import ipaddress,json; print(ipaddress.IPv4Network(json.load(open("/var/lib/facilitu/config.json"))["adminNetwork"]))')
ipt() { iptables -w "$@"; }
ipt -S FACILITU_INPUT >/dev/null 2>&1 || ipt -N FACILITU_INPUT
ipt -S FACILITU_SUPPORT >/dev/null 2>&1 || ipt -N FACILITU_SUPPORT
ipt -F FACILITU_INPUT
ipt -A FACILITU_INPUT -i lo -j RETURN
ipt -A FACILITU_INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
ipt -A FACILITU_INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT
ipt -A FACILITU_INPUT -p tcp --dport 22 -s "$admin" -j ACCEPT
ipt -A FACILITU_INPUT -p tcp --dport 22 -j FACILITU_SUPPORT
ipt -A FACILITU_INPUT -p icmp -j RETURN
ipt -A FACILITU_INPUT -p udp --sport 67 --dport 68 -j RETURN
ipt -A FACILITU_INPUT -j REJECT
ipt -C INPUT -j FACILITU_INPUT 2>/dev/null || ipt -I INPUT 1 -j FACILITU_INPUT
# This installer publishes an IPv4 A record. Restrict SSH over IPv6 independently.
if ip6tables -w -S INPUT >/dev/null 2>&1; then
  ip6tables -w -C INPUT ! -i lo -p tcp -m multiport --dports 22,3100,8180,5432,6379 -j REJECT 2>/dev/null ||
    ip6tables -w -I INPUT 1 ! -i lo -p tcp -m multiport --dports 22,3100,8180,5432,6379 -j REJECT
fi
