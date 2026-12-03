using System;
using UnityEngine;
using Object = UnityEngine.Object;

// The mods' hotfix DLL. The DLL mod's data hook adds two persistent calls of this method to the
// world camera's camera-live UnityEvent; the game's own HybridCLR bootstrap stub behind that
// name loads this package from its LocalLow CodeRes folder, and the second call runs this body.
//
// Identity requirements (must match the game's AOT stub): the output file name is the assembly
// name (Assembly-CSharp.dll), a global static class CsHotfix with exactly one method,
// public static void ApplyHotfix2().
//
// Keep the image MINIMAL: one type, one method, everything inline. No static fields, no nested
// types, no extra methods — an enriched image loads but every dispatch fails at bind time on
// this game build ("ExecutionEngineException: method not exist"). Rebuild with
// maintainer-tools/build-dll.js; both the source and the compiled DLL are committed.
//
// The body runs once per boot: the run-once state is a marker GameObject that survives scene
// loads (GameObject.Find cannot see DontDestroyOnLoad objects, hence the FindObjectsOfType
// scan), and a fresh process has no marker. The marker is created only when the work has stuck
// durably; until then every camera-live transition retries it, so a first run that finds
// nothing (or throws) is simply tried again later — no re-run of a finished boot.
//
// The work: features, configured in luk-mods.ini (plain ini: one "<flag> = true|false" per
// feature, written by the launcher next to this DLL; a missing line or file = off). The
// launcher can only deploy files, so that text is the DLL's settings channel — read once per
// boot, before any feature's code runs. The flags are matched as "\n<flag> = true", so a
// flag's code only runs when its own line says true.
//
// The hiding features here hide the network panel (moduleNetworkInfo, the bottom-left cluster
// of the main page): the game loads that module from a buildin StreamingAssets pack, which a
// data patch must not touch, so it is hidden at runtime instead. Resources.FindObjectsOfTypeAll
// returns live instances (any scene, cached or inactive) AND the prefab asset YooAsset keeps in
// memory: disabling the Behaviours on an asset makes every later instantiation come up
// disabled too, which is what makes the one-shot hide durable. Objects are matched by name but
// only when the panel is an ancestor (the prefab asset is rooted at "moduleNetworkInfo"; a
// live instance, renamed by the game's UI framework, is "NetworkInfo" under [UI Root]) —
// names like "imgSign1" are too generic to match anywhere in memory.
//
// hide-uid: hide the UID text (txt_uid, shown as "UID:<id>").
// hide-ping: hide the ping indicator (imgNet, imgSign1-3, txt_net — the signal icon, the
// signal bars and the "<n>ms" text).
//
// Hide HUD controls (the key hints next to icons) is NOT here: those widgets' prefabs are
// unloaded by the time this body runs, so nothing runtime-side can reach them — that feature
// is a data patch on their prefabs instead (hud-controls-config,
// core/formats/hud-controls-config.js).
public static class CsHotfix
{
    public static void ApplyHotfix2()
    {
        // The marker check is cheap and gates everything: once a boot's work is done, every
        // later dispatch stops here.
        Object[] seen = Object.FindObjectsOfType(typeof(Transform));
        for (int i = 0; i < seen.Length; i++)
        {
            if (seen[i].name == "luk-mods-dll-loaded") return;
        }

        string cfg = null;
        try
        {
            cfg = System.IO.File.ReadAllText(Application.persistentDataPath + "/CodeRes/HybridCLR/HotfixDlls/luk-mods.ini");
        }
        catch (Exception) { cfg = null; } // no config: every feature is off

        bool hideUid = cfg != null && cfg.Contains("\nhide-uid = true");
        bool hidePing = cfg != null && cfg.Contains("\nhide-ping = true");
        bool uidAsset = false, uidFound = false;
        bool pingAsset = false, pingFound = false;
        if (hideUid || hidePing)
        {
            try
            {
                Object[] all = Resources.FindObjectsOfTypeAll(typeof(GameObject));
                for (int i = 0; i < all.Length; i++)
                {
                    GameObject go = all[i] as GameObject;
                    if (go == null) continue;
                    string n = go.name;
                    bool uidHit = hideUid && n == "txt_uid";
                    bool pingHit = hidePing && (n == "txt_net" || n == "imgNet" || n == "imgSign1" || n == "imgSign2" || n == "imgSign3");
                    if (!uidHit && !pingHit) continue;
                    // only the network panel's own objects: names like "imgSign1" are too
                    // generic to match anywhere in memory. The prefab asset is rooted at
                    // "moduleNetworkInfo"; a live instance, renamed by the game's UI
                    // framework, sits under [UI Root] as "NetworkInfo".
                    Transform t = go.transform.parent;
                    bool inPanel = false;
                    while (t != null)
                    {
                        string tn = t.name;
                        if (tn == "moduleNetworkInfo" || tn == "NetworkInfo") { inPanel = true; break; }
                        t = t.parent;
                    }
                    if (!inPanel) continue;
                    // a prefab asset belongs to no scene; an instance (even DontDestroyOnLoad) does
                    bool asset = !go.scene.IsValid();
                    if (uidHit) { uidFound = true; if (asset) uidAsset = true; }
                    if (pingHit) { pingFound = true; if (asset) pingAsset = true; }
                    Component[] comps = go.GetComponents(typeof(Behaviour));
                    for (int j = 0; j < comps.Length; j++)
                    {
                        if (comps[j] != null) ((Behaviour)comps[j]).enabled = false;
                    }
                }
                if (hideUid)
                {
                    if (uidAsset) Debug.Log("[luk-mods] hide-uid: hidden (prefab asset and instances)");
                    else if (uidFound) Debug.Log("[luk-mods] hide-uid: hidden (instance only, will retry)");
                    else Debug.Log("[luk-mods] hide-uid: txt_uid not in memory yet, will retry");
                }
                if (hidePing)
                {
                    if (pingAsset) Debug.Log("[luk-mods] hide-ping: hidden (prefab asset and instances)");
                    else if (pingFound) Debug.Log("[luk-mods] hide-ping: hidden (instance only, will retry)");
                    else Debug.Log("[luk-mods] hide-ping: not in memory yet, will retry");
                }
            }
            catch (Exception e)
            {
                Debug.Log("[luk-mods] hide hook error: " + e.Message);
            }
        }
        bool durable = (!hideUid || uidAsset) && (!hidePing || pingAsset);
        if (!durable) return; // no marker: the next camera-live transition retries
        Object.DontDestroyOnLoad(new GameObject("luk-mods-dll-loaded"));
    }
}
