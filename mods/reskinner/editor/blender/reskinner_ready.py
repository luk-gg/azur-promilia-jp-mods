"""LUK.GG Reskinner: run after ap_editor.py (or ap_model_preview.py) in the editor window. It
tells the launcher, through the file after --ready, whether the window is ready: "ok", or
"error <why>" when the editor did not start (its own error is then in Blender's console)."""
import os
import sys

import bpy

args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ready = args[args.index("--ready") + 1] if "--ready" in args and args.index("--ready") + 1 < len(args) else ""


def tell(text):
    if not ready:
        return
    tmp = ready + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.replace(tmp, ready)


try:
    if hasattr(bpy.types, "LUKGG_PT_preview"):
        tell("ok")  # the model preview window (outfits the editor does not shape)
    elif not hasattr(bpy.types, "AP_PT_editor"):
        tell("error the editor did not start")
    elif not getattr(bpy.context.scene, "ap_ready", False):
        tell("error the editor could not set up this character")
    else:
        tell("ok")
except Exception as exc:  # never leave the launcher waiting
    tell("error %s" % exc)
