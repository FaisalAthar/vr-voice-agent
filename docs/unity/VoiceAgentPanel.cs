// Shows the voice agent page on a panel in your scene, using Vuplex 3D WebView
// (https://developer.vuplex.com). Put it on the same GameObject as a WebViewPrefab
// or CanvasWebViewPrefab, and set the url to the agent's headset link from the builder.
// Check the method names against the Vuplex version you install.
using UnityEngine;
using Vuplex.WebView;

public class VoiceAgentPanel : MonoBehaviour
{
    [Tooltip("Headset link from the builder, e.g. https://your-server/talk.html?agent=vr-lab-guide&autostart=1")]
    public string url;

    [Tooltip("Optional: a controller button that works as push-to-talk")]
    public OVRInput.Button pushToTalk = OVRInput.Button.None;

    BaseWebViewPrefab prefab;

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
        // Messages from the page: {type:"state"|"user"|"agent"|"level"|"error", ...}
        prefab.WebView.MessageEmitted += (sender, e) => OnPageMessage(e.Value);
        prefab.WebView.LoadUrl(url);
    }

    void Update()
    {
        if (prefab == null || prefab.WebView == null || pushToTalk == OVRInput.Button.None) return;
        if (OVRInput.GetDown(pushToTalk)) Send("talk-start");
        if (OVRInput.GetUp(pushToTalk)) Send("talk-end");
    }

    // Commands the page understands: talk (toggle), talk-start, talk-end, stop, restart
    public void Send(string type) => prefab.WebView.PostMessage("{\"type\":\"" + type + "\"}");
    public void Talk() => Send("talk");
    public void StopSpeaking() => Send("stop");
    public void Restart() => Send("restart");

    void OnPageMessage(string json)
    {
        // Example: drive an avatar. "level" (0..1) arrives about 15 times a second while the agent speaks,
        // which is enough for simple mouth movement; "state" tells you listening / thinking / speaking.
        // Debug.Log("Voice agent: " + json);
    }
}
