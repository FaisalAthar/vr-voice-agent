# Adding the voice agent to a Unity app (Meta Quest standalone)

The app shows the talk page on a panel in the scene. Nothing else in your project has to change.

## 1. Add a web view

Quest has no built-in way to show a web page inside a Unity scene, so use a plugin. These steps use **Vuplex 3D WebView** for Android, a paid plugin that supports Meta Quest. Check its licence terms for the number of apps and devices you deploy.

1. Import 3D WebView for Android into the project.
2. Add a **CanvasWebViewPrefab** to a world-space canvas (or a **WebViewPrefab** for a plain 3D panel) where the user can see it. About 1280 × 800 pixels suits the talk page.
3. Leave its initial URL empty; the script below loads the page.

## 2. Allow the microphone

- In **Player Settings → Android**, make sure the app requests `android.permission.RECORD_AUDIO`. (Add it to `Assets/Plugins/Android/AndroidManifest.xml` if you use a custom manifest. Vuplex's microphone docs also mention `MODIFY_AUDIO_SETTINGS`.)
- Web pages in a web view can only use the microphone if the app turns it on, with `Web.SetCameraAndMicrophoneEnabled(true)` before any web view is created. The script does that.

## 3. Add the script

Copy [`unity/VoiceAgentPanel.cs`](unity/VoiceAgentPanel.cs) into your project, put it on the web view's GameObject, and paste the agent's **headset link** from the builder into `url`. Links from the builder start by themselves and listen hands-free.

**Five sessions:** call `Open(sessionNumber, gameSummary)` at the end of each game session instead of setting `url`. It opens that session's link, with what happened in the game as context. Listen for the `ended` message to continue the game, and `alert` to call staff.

The script uses `OVRInput` for an optional push-to-talk controller button (Meta XR SDK). If your project uses the XR Interaction Toolkit instead, delete the `pushToTalk` lines and call `Send("talk-start")` / `Send("talk-end")` from your own input action.

## 4. Test on one headset first

Check, in this order:

1. The page loads (if not: the headset can't reach the server, or it isn't HTTPS).
2. Quest asks for microphone permission, and the status changes to "Listening" when you press the microphone.
3. What you say appears as text (if not: the microphone isn't reaching the page; recheck step 2, and the server's speech-to-text address).
4. The agent answers out loud.

## Talking to the page from Unity

The page and Unity can send each other messages, so you can control the conversation from controller buttons and animate an avatar.

**Unity → page** (`WebView.PostMessage`):

| Message | Does |
|---|---|
| `{"type":"talk"}` | Same as tapping the microphone: start listening, stop listening, or interrupt the agent |
| `{"type":"talk-start"}` / `{"type":"talk-end"}` | Push-to-talk: listen while a button is held |
| `{"type":"stop"}` | Stop the agent speaking |
| `{"type":"restart"}` | Start the conversation over |
| `{"type":"start"}` | Start, if the link doesn't start by itself |
| `{"type":"end"}` | End the conversation now (it then reports `ended`) |
| `{"type":"context","text":"..."}` | What happened in the game, for the agent to refer to (send before the user starts talking) |

**Page → Unity** (`WebView.MessageEmitted`):

| Message | When |
|---|---|
| `{"type":"ready"}` | Page loaded |
| `{"type":"state","state":"idle"\|"listening"\|"transcribing"\|"thinking"\|"speaking"}` | Every change |
| `{"type":"user","text":"..."}` | What the user said |
| `{"type":"agent","text":"..."}` | The agent's full reply |
| `{"type":"level","value":0.0-1.0}` | About 15 times a second while the agent speaks, for mouth movement |
| `{"type":"error","message":"..."}` | Something went wrong |
| `{"type":"ended","reason":"time"\|"unity","session":2,"minutes":5.1}` | The conversation is over: continue the game |
| `{"type":"alert","reason":"safety","text":"..."}` | The user talked about harming themselves; the fixed safety message was spoken and the page stopped listening. Get staff. |

You can hide the panel and use only these messages with your own UI, but the panel must stay active, because it is what records and plays the audio.

## If a web view doesn't work out

The same server works from Unity without a browser: record with `Microphone.Start`, send the audio to `/api/stt`, send the conversation to `/api/chat` with `{"agentId": "...", "messages": [...]}`, and play `/api/tts` audio through an `AudioSource`. That's more Unity code, but it needs no plugin.
