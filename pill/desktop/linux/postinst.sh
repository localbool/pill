#!/bin/sh
# Loads the libkrun helper's AppArmor profile where AppArmor runs. A failure
# here never fails the install: the helper then runs unconfined, as before.
if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then
    apparmor_parser -r -T -W /etc/apparmor.d/pill-vm-krun >/dev/null 2>&1 || true
fi
exit 0
