# What the shipped triggers' programs print

Read by `tests/integration_shipped_triggers.rs`. No account was used: nothing here is a real name, id, address or token.

- Every file but Tailscale's is what the program its manifest pins printed on 2026-12-27 (Linux x86-64) when a local stand-in answered for the service. What the stand-in said is made up, and says `SECRET` where a real answer can hold one.
- `tailscale.signed-out.json` is from a real `tailscaled` 1.106.6 that never signed in. Its key is all zeros; the machine's name is replaced with `example`.
