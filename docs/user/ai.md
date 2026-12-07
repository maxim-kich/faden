# AI proofreading

AI proofreading finds typos, spelling mistakes, and slips in punctuation and
formatting. It doesn't rewrite your text. Settings → AI is where you set it
up; starting a proofread isn't in Faden yet.

You bring your own key. Faden uses [OpenRouter](https://openrouter.ai), a
service that passes requests on to many AI models. You pay OpenRouter for
what you use; Faden doesn't charge for it and never sees your text.

## Setting it up

Open Settings → AI.

- **OpenRouter key**: make a key at openrouter.ai and paste it here. It is
  hidden while you type; the eye button shows it. **Check key** asks
  OpenRouter whether it accepts the key and, if the key has a spending
  limit, how much it can still spend. **Remove key** deletes it from this
  device.
- **Model**: the OpenRouter model that proofreads. Small, fast models suit
  proofreading. Left empty, it is `anthropic/claude-haiku-5.5`.
- **Edits**: **Approve**, the default, shows each edit for you to accept or
  reject. **Auto** lets the AI make its edits in your text straight away.

## What is sent where

- Nothing is sent until you start a proofread. **Check key** sends only the
  key.
- When you start a proofread, the text goes from this device straight to
  OpenRouter, which passes it to the model you chose. Faden asks OpenRouter
  to use only providers that don't keep or train on what they are sent.
- The key and these settings are kept on this device only, in this browser
  or in the desktop app. They aren't part of your writing, your backups or
  your exports, so a backup you pass on doesn't pass on your key. On another
  device, add the key again.
