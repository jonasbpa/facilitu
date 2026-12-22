# Ubuntu server checklist

Checks for a server set up with the Ubuntu installer. The [setup guide](ubuntu-server-setup.md) (in Portuguese) has the full steps, and [Self-hosting](../SELF_HOSTING.md#ubuntu-installer-and-instance-settings) explains how each part works.

## Before installing

- **Server:** Ubuntu 24.04 on amd64 or arm64, used only for Facilitu. On OCI, one A1 Flex VM with 2 OCPUs uses most of the monthly free allowance, so a second VM for a restore test can be billed.
- **Console access:** set a password for the administrator account and sign in once through the provider's console. If your address changes, the console is the only way to run `set-admin-network`.
- **Provider firewall:** allow TCP 80 and 443 from anywhere and SSH only from your administration address. On OCI, use a public subnet with an Internet Gateway, and check other security lists and network security groups for wider rules.
- **Host firewall:** the installer adds its own chains in front of the existing rules for IPv4 and IPv6, on every port `sshd` uses, and leaves Oracle's storage and metadata rules alone. Do not enable UFW over Oracle Ubuntu's rules. [Oracle guest firewall guidance](https://docs.oracle.com/en-us/iaas/Content/Compute/References/bestpracticescompute.htm)
- **DNS:** point the A record directly at the server, without a CDN proxy. Leave AAAA out: SSH is IPv4 only, and IPv6 needs routing and provider rules of its own.

## After installing

- **Access:** open a second SSH connection before closing the first.
- **Site:** check HTTPS, `/api/health/ready`, sign-in and live updates. Ports 3100, 8180, 5432 and 6379 must not answer from outside. Reboot once and check again.
- **Backup:** run the first backup and open an archive with the offline key before connecting banks. Rehearse a restore with fictional data.
- **Support access:** after revoking it, remove the provider firewall rule too. The host command cannot do that.
