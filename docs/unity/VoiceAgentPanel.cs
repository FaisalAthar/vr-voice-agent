// Shows the voice agent page on a panel in your scene, using Vuplex 3D WebView
// (https://developer.vuplex.com). Put it on the same GameObject as a WebViewPrefab
// or CanvasWebViewPrefab. Check the Vuplex method names against the version you install.
//
// One conversation:  set `url` to a headset link from the builder.
// Several sessions:  set `url` to any of the agent's links, then call Open(2, "what happened")
//                    at the end of game session 2. Hook up onEnded to continue the game.
using System;
using UnityEngine;
using UnityEngine.Events;
using Vuplex.WebView;

public class VoiceAgentPanel : MonoBehaviour
{
    [Tooltip("Headset link from the builder, e.g. https://your-server/talk.html?agent=vape-quit-coach&session=1&autostart=1&mode=free")]
    public string url;

    [Tooltip("Load `url` as soon as the panel is ready. Turn off if you call Open() yourself.")]
    public bool openOnStart = true;

    [Tooltip("Optional: a controller button that works as push-to-talk (Meta XR SDK)")]
    public OVRInput.Button pushToTalk = OVRInput.Button.None;

    [Tooltip("The conversation finished (time limit reached, or End() was called).")]
    public UnityEvent onEnded;

    [Tooltip("The user talked about harming themselves. The page spoke the safety message and stopped listening: get staff.")]
    public UnityEvent onAlert;

    BaseWebViewPrefab prefab;

    [Serializable] class PageMessage { public string type; public string reason; public string state; public string text; public float value; public int session; }

    void Awake()
    {
#if UNITY_ANDROID && !UNITY_EDITOR
        // Quest asks the user once for microphone permission.
        if (!UnityEngine.Android.Permission.HasUserAuthorizedPermission(UnityEngine.Android.Permission.Microphone))
            UnityEngine.Android.Permission.RequestUserPermission(UnityEngine.Android.Permission.Microphone);
#endif
        // Lets web pages use the microphone. Must run before any webview is created.
        Web.SetCameraAndMicrophoneEnabled(true);
        prefab = GetComponent<BaseWebViewPrefab>();
    }

    async void Start()
    {
        await prefab.WaitUntilInitialized();
        prefab.WebView.MessageEmitted += (sender, e) => OnPageMessage(e.Value);
        if (openOnStart && !string.IsNullOrEmpty(url)) prefab.WebView.LoadUrl(url);
    }

    /// Opens the reflection for a game session (1-5), optionally with a short summary of what
    /// the player did, e.g. "Resisted 3 of 4 cravings; chose to leave the party early."
    /// Every call starts a fresh conversation, so nothing from the previous player carries over.
    public async void Open(int session, string gameSummary = "")
    {
        await prefab.WaitUntilInitialized();
        var u = SetParam(url, "session", session.ToString());
        u = SetParam(u, "autostart", "1");
        u = SetParam(u, "context", gameSummary ?? "");
        prefab.WebView.LoadUrl(u);
    }

    void Update()
    {
        if (prefab == null || prefab.WebView == null || pushToTalk == OVRInput.Button.None) return;
        if (OVRInput.GetDown(pushToTalk)) Send("talk-start");
        if (OVRInput.GetUp(pushToTalk)) Send("talk-end");
    }

    // Commands the page understands: talk, talk-start, talk-end, stop, restart, start, end, context
    public void Send(string type) => prefab.WebView.PostMessage("{\"type\":\"" + type + "\"}");
    public void Talk() => Send("talk");
    public void StopSpeaking() => Send("stop");
    public void End() => Send("end");

    void OnPageMessage(string json)
    {
        PageMessage m;
        try { m = JsonUtility.FromJson<PageMessage>(json); } catch { return; }
        if (m == null) return;
        if (m.type == "ended") onEnded?.Invoke();
        else if (m.type == "alert") onAlert?.Invoke();
        // "state" (idle / listening / thinking / speaking) and "level" (0-1, about 15 times a second
        // while the agent speaks) can drive an avatar: m.state, m.value.
    }

    static string SetParam(string link, string key, string value)
    {
        var parts = link.Split('#')[0].Split(new[] { '?' }, 2);
        var kept = new System.Collections.Generic.List<string>();
        if (parts.Length > 1)
            foreach (var p in parts[1].Split('&'))
                if (p.Length > 0 && !p.StartsWith(key + "=")) kept.Add(p);
        if (!string.IsNullOrEmpty(value)) kept.Add(key + "=" + Uri.EscapeDataString(value));
        return parts[0] + (kept.Count > 0 ? "?" + string.Join("&", kept) : "");
    }
}
