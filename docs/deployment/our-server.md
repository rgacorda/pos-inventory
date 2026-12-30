# Our server

What is set up on the current machine, from the notes of April 2026. Update this when something changes.

| Part | Now |
| --- | --- |
| Machine | Dell OptiPlex 3046 with an NVMe disk |
| Internet | PLDT with a fixed IP address, and PLDT's own router |
| System | Ubuntu Server LTS, UEFI |
| Router | Forwards ports 80 and 443 to the server. UPnP, DMZ, and remote administration are off |
| Firewall | UFW: only 22, 80, and 443 are open |
| SSH | Keys only (ed25519). Passwords and root are off |
| Protection | Fail2Ban |
| Docker | Docker with Compose, and Nginx in a container |

The notes name the Docker network `web`, while [First install](first-install.md) uses `pos-network`. To see which one is used:

```bash
docker network ls
grep -A3 '^networks:' ~/production/docker-compose.yml
```

## Worth adding

- SSH only from known addresses, or through a VPN such as WireGuard
- A limit in Nginx on how often the API can be called, above all for signing in
- Security headers in Nginx
- An alert when the store, the disk, or the nightly backup has a problem
- Backups on a second place outside the building
