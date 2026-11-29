#!/bin/bash
# Removes the relaybot. profile helper.
if [ "$(uname)" = "Darwin" ]; then
  rm -rf "$HOME/Library/Application Support/relaybot"
  rm -f "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.arges.relaybot.json"
else
  rm -rf "$HOME/.local/share/relaybot"
  rm -f "$HOME/.config/google-chrome/NativeMessagingHosts/com.arges.relaybot.json"
fi
echo "relaybot. helper removed."
