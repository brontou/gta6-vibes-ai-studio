import paramiko, sys

cmds = [
    "ps aux | head -25",
    "echo ---; ls /app/.next/standalone/ 2>&1 | head -15",
    "echo ---; env | grep -iE 'port|hostname|database|storage' ",
    "echo ---; ss -tlnp 2>/dev/null || netstat -tlnp 2>/dev/null || cat /proc/net/tcp | head -10",
]

c = paramiko.SSHClient()
c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect("ssh.railway.com", username="sbx:07a32c53-40d3-4d04-9648-8067c56756d1:6f1ccd62-4dc2-4bf0-92f5-9ac568b7cda3",
          port=22, timeout=30, allow_agent=False, look_for_keys=False)
for cmd in cmds:
    _, out, err = c.exec_command(cmd, timeout=20)
    print(f"\n$ {cmd}")
    print(out.read().decode()[:2000])
    if err.read().decode().strip():
        print("ERR:", err.read().decode()[:500])
c.close()
