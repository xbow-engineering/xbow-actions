# Self-hosted runners behind a proxy

The actions send XBOW and GitHub requests through the runner's proxy, using the same rules as the GitHub
Actions toolkit.

- `HTTPS_PROXY` or `HTTP_PROXY` sets the proxy. Hosts in `NO_PROXY` and loopback addresses go direct.
- Credentials in the proxy URL are sent to the proxy and masked in logs.
- If the proxy re-signs TLS, add its CA certificate with `NODE_EXTRA_CA_CERTS`.

Most runners set these already. The workflow sets them explicitly to show them.
