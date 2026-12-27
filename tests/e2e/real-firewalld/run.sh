#!/bin/bash
# run.sh <folder>, as root on a throwaway Ubuntu machine: what real firewalld answers a person in a login session,
# under the policy Ubuntu ships and under the desktop policy, for the look as it is and with polkit asked first.
set -uo pipefail
W="$1"; ACT=/usr/share/polkit-1/actions
export DEBIAN_FRONTEND=noninteractive
(apt-get update && apt-get install -y firewalld python3-dbus python3-gi polkitd) >/tmp/apt.log 2>&1 || { tail -20 /tmp/apt.log; exit 1; }
useradd -m -s /bin/bash -G sudo person
ufw --force disable >/dev/null 2>&1
systemctl enable --now firewalld >/dev/null 2>&1; systemctl is-active firewalld || exit 1
chmod -R a+rX "$W"
session() { systemd-run --quiet --wait --pipe --collect -p User=person -p PAMName=login bash "$W/session.sh" "$W" 2>&1; }
ports() { firewall-cmd --quiet --permanent --remove-port=47623/tcp --remove-port=47624/tcp; for p in $1; do firewall-cmd --quiet --permanent --add-port=$p/tcp; done; firewall-cmd --quiet --reload; echo "  ports let in: ${1:-none}"; }
. /etc/os-release; echo "$PRETTY_NAME, firewalld $(firewall-cmd --version), $(pkcheck --version)"
ls -l $ACT | grep -i firewalld; ls /etc/polkit-1/rules.d /usr/share/polkit-1/rules.d 2>/dev/null
echo; echo "== the policy Ubuntu ships"
grep -A8 'FirewallD1.config.info"' $ACT/org.fedoraproject.FirewallD1.policy | grep allow_
echo "  asked outside a session:"; sudo -u person firewall-cmd --query-port=47623/tcp; echo "  exit $?"
ports "47623"; session
ports "47623 47624"; session
echo; echo "== the desktop policy"
rm -f $ACT/*FirewallD1*.policy; cp "$W/desktop.policy" $ACT/org.fedoraproject.FirewallD1.policy; systemctl restart polkit; sleep 2
ports "47623"; session
ports ""; session
ports "47623 47624"; session
systemctl stop firewalld
