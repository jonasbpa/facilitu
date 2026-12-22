# Facilitu installer checklist

For the person who helps someone set up their own server. The [setup guide](friend-setup.md) (in Portuguese) is complete by itself. This list covers what a helper should check, because the person owns every account and key.

- **Server:** the person's own OCI tenancy in its Brazilian home region, or another Ubuntu 24.04 amd64 or arm64 VPS. Check the tenancy allowance and have them create an actual-spend budget alert. One 2 OCPU A1 Flex VM uses most of the monthly allowance, so check costs before adding an overlapping VM for a restore test.
- **Way back in:** confirm that the person can sign in through the provider's console with a password before relying on SSH. A home address changes, and the console is then the only way to run `set-admin-network`.
- **Provider firewall:** a public subnet with an Internet Gateway and a public IPv4. Allow TCP 80 and 443 from anywhere and SSH only from the person's address. Check other security lists and network security groups for wider rules.
- **Host firewall:** the installer adds its own chains in front of the existing rules for IPv4 and IPv6, on every port `sshd` uses, and leaves Oracle's storage and metadata rules alone. Do not enable UFW over Oracle Ubuntu's rules. [Oracle guest firewall guidance](https://docs.oracle.com/en-us/iaas/Content/Compute/References/bestpracticescompute.htm)
- **DNS:** the A record points directly at the server, without a CDN proxy. Say plainly that whoever controls a borrowed name such as `x.jonasbpa.dev` can redirect it. Leave AAAA out: SSH is IPv4 only, and IPv6 needs routing and provider rules of its own.
- **After installing:** open a second SSH connection before closing the first. Verify HTTPS, `/api/health/ready`, sign-in and live updates, and that ports 3100, 8180, 5432 and 6379 do not answer from outside. Reboot once and check again.
- **Backup:** run the first backup and open an archive with the offline key before connecting banks. Rehearse a restore with fictional data.
- **Support:** prefer guiding while the person types. Limited access has no `sudo` and cannot reach the database, Redis, the app ports or the container networks. Anything that needs an administrator means the helper can see everything, so say so before accepting it. Remind the person to remove the provider rule afterwards.
