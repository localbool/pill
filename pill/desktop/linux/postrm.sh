#!/bin/sh
# Unloads the Isolated VM helpers' AppArmor profiles (pill-vm-krun and
# pill-vm-net) when the package goes for good: Debian's `remove` or `purge`,
# or RPM's erase ($1 = 0). An RPM upgrade ($1 = 1) and a Debian `upgrade`
# keep them; the new package's postinst loads its own.
#
# By then the profile file is gone (neither dpkg nor RPM keeps it past
# removal), so each profile is unloaded by name through the kernel's own
# interface where apparmor_parser has no file to read. Systems without
# AppArmor (Fedora and others with SELinux) have nothing to unload; nothing
# here ever fails the removal.
case "$1" in
    remove | purge | 0) ;;
    *) exit 0 ;;
esac
apparmor=/sys/kernel/security/apparmor
[ -d "$apparmor" ] || exit 0
if [ -f /etc/apparmor.d/pill-vm-krun ] && command -v apparmor_parser >/dev/null 2>&1; then
    apparmor_parser -R /etc/apparmor.d/pill-vm-krun >/dev/null 2>&1 || true
fi
for profile in pill-vm-krun pill-vm-net; do
    if [ -w "$apparmor/.remove" ] && grep -q "^$profile " "$apparmor/profiles" 2>/dev/null; then
        printf '%s' "$profile" >"$apparmor/.remove" 2>/dev/null || true
    fi
done
exit 0
