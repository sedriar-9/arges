#!/bin/bash
# Installs the relaybot. profile helper for Google Chrome (macOS and Linux).
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
EXT_ID="cglfgclglgabjhfpgkkdifgmcdgbochp"
if [ "$(uname)" = "Darwin" ]; then
  DEST="$HOME/Library/Application Support/relaybot"
  HOSTS="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
else
  DEST="$HOME/.local/share/relaybot"
  HOSTS="$HOME/.config/google-chrome/NativeMessagingHosts"
fi
mkdir -p "$DEST" "$HOSTS"
cp "$HERE/relaybot-helper.pl" "$DEST/relaybot-helper.pl"
chmod 755 "$DEST/relaybot-helper.pl"
cat > "$HOSTS/com.arges.relaybot.json" <<JSON
{
  "name": "com.arges.relaybot",
  "description": "relaybot. profile helper",
  "path": "$DEST/relaybot-helper.pl",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
JSON
echo
echo "relaybot. helper installed."
echo "Quit Chrome completely (Cmd+Q) and open it again."
echo
