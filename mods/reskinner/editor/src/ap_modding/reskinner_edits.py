"""Save storage for the AP editor window when the LUK.GG Reskinner opens it (ap_editor.py --store
reskinner): the same interface as LUK.GG Studio's ap_modding.studio_edits, kept in the
Reskinner's custom outfit folder instead of Studio's edits workspace.

    <edits>/<name>.blend       the custom outfit's saved project (what Save publishes)
    <edits>/<name>.glb         its preview for the Reskinner's lists (written with each save)
    <edits>/<name>.lock        {"pid"}: the Blender window that holds this custom version (the
                               launcher writes it when it opens the window)
    <edits>/.unsaved/          the working copy the editor window has open
    <edits>/.saving/           one save's staging (removed after the save)
    <edits>/.unsaved-kept/     working copies kept after a failed save
    <mods>/<name>/             the export for the game builder (mod.json and its .npz files)

<edits> is data\\reskinner\\customs\\<outfit>, <name> the custom version's number.

A save is all or nothing: the project, the export and the preview are all written to staging
first; then they replace the saved ones together, and if any replacement fails the previous
ones are put back. A save is refused when this window no longer holds the custom version (its
lock names another process) or when the saved project changed after this window opened it.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import time
import uuid
from pathlib import Path


class EditError(RuntimeError):
    pass


def _sha(path: Path) -> str | None:
    try:
        digest = hashlib.sha256()
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


def revision(edits, mods, name) -> str:
    """The saved project's identity (empty when there is none yet)."""
    return (_sha(Path(edits) / f"{name}.blend") or "")[:16]


def _folder_digest(folder: Path) -> str | None:
    if not folder.is_dir():
        return None
    digest = hashlib.sha256()
    for path in sorted(p for p in folder.rglob("*") if p.is_file()):
        digest.update(str(path.relative_to(folder)).encode())
        digest.update((_sha(path) or "").encode())
    return digest.hexdigest()


def transaction(edits, mods, name) -> dict:
    """Fresh staging paths for one save: a retry never reuses an earlier save's files."""
    tx = uuid.uuid4().hex[:12]
    folder = Path(edits) / ".saving" / f"{name}.{tx}"
    return {"name": name, "tx": tx, "folder": str(folder), "blend": str(folder / "project.blend"),
            "mod": str(Path(mods) / f"{name}.{tx}.saving")}


def discard(txn: dict) -> None:
    for path in (txn["mod"], txn["folder"]):
        if Path(path).is_dir():
            shutil.rmtree(path, ignore_errors=True)


def acquire(edits, name, pid, identity=None) -> None:  # the launcher writes the lock when it opens the window
    return None


def release(edits, name, pid) -> None:  # the launcher removes the lock when that window ends
    return None


def _check_holder(edits: Path, name) -> None:
    """Refuse a save from a window that no longer holds this custom version."""
    try:
        data = json.loads((edits / f"{name}.lock").read_text("utf-8"))
    except (OSError, ValueError):
        return  # no lock: this window was opened without the launcher's guard
    if isinstance(data, dict) and data.get("pid") not in (None, os.getpid()):
        raise EditError("This window no longer holds this custom outfit (it was opened again in another "
                        "window); the save was not applied.")


def keep_working_copy(edits, name, source, reason) -> Path | None:
    """Keep a working copy that holds work not in the saved edit before it would be replaced."""
    source = Path(source)
    if not source.is_file():
        return None
    stamp = time.strftime("%Y%m%d-%H%M%S")
    target = Path(edits) / ".unsaved-kept" / f"{name}-{stamp}-{os.getpid()}-{uuid.uuid4().hex[:6]}.blend"
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)
    target.with_suffix(".txt").write_text(reason, "utf-8")
    return target


def _remove(path: Path) -> None:
    if path.is_dir():
        shutil.rmtree(path, ignore_errors=True)
    elif path.exists():
        try:
            path.unlink()
        except OSError:
            pass


def _publish(pairs) -> None:
    """Move each staged path onto its target, all or nothing: the previous targets are moved aside
    first and put back if any move fails; they are removed once every move succeeded."""
    tag = ".prev-" + uuid.uuid4().hex[:8]
    moved = []  # (target, its previous version moved aside or None, whether the new one is in place)
    try:
        for staged, target in pairs:
            backup = None
            if target.exists():
                backup = target.with_name(target.name + tag)
                os.replace(target, backup)
            moved.append([target, backup, False])
            os.replace(staged, target)
            moved[-1][2] = True
    except Exception:
        for target, backup, placed in reversed(moved):
            if placed:
                _remove(target)
            if backup is not None and backup.exists():
                os.replace(backup, target)
        raise
    for _, backup, _ in moved:
        if backup is not None:
            _remove(backup)


def export_preview(glb: Path) -> None:
    """The edited character as the Reskinner's preview: the kept game meshes of this scene as
    shown (shape, proportions and height applied), without the rig; written whole or not at all.
    The scene's selection and active object are put back afterwards."""
    import bpy

    context = bpy.context
    layer = context.view_layer
    meshes = [o for o in layer.objects if o.type == "MESH" and "ap_mesh_name" in o
              and bool(getattr(o, "ap_keep", True)) and not o.hide_get()]
    if not meshes:
        raise EditError("This file has no character meshes to show")
    selected = list(context.selected_objects)
    active = layer.objects.active
    locked = {o: o.hide_select for o in meshes}
    tmp = Path(f"{glb}.{os.getpid()}.writing.glb")

    def select(objects, state):
        for o in objects:
            try:
                o.select_set(state)
            except (RuntimeError, ReferenceError):
                pass

    try:
        select(selected, False)
        for o in meshes:
            o.hide_select = False
        select(meshes, True)
        options = dict(filepath=str(tmp), export_format="GLB", use_selection=True, export_apply=True)
        try:
            result = bpy.ops.export_scene.gltf(**options, export_skins=False, export_morph=False,
                                               export_animations=False, export_extras=True)
        except TypeError:  # an older exporter without some of these options
            result = bpy.ops.export_scene.gltf(**options)
        if "FINISHED" not in result:
            raise EditError("The preview could not be exported")
        os.replace(tmp, glb)
    finally:
        _remove(tmp)
        select(meshes, False)
        for o, state in locked.items():
            try:
                o.hide_select = state
            except ReferenceError:
                pass
        select(selected, True)
        try:
            layer.objects.active = active
        except (RuntimeError, ReferenceError):
            pass


def commit(edits, mods, txn: dict, base_revision: str, pid=None, timeout=5) -> dict:
    """Publish a staged save (transaction()) as the custom version's project, export and preview,
    all together. A refused or failed save keeps the previous saved project, export and preview."""
    edits, mods = Path(edits), Path(mods)
    name = txn["name"]
    folder = Path(txn["folder"])
    staged_blend, staged_mod = Path(txn["blend"]), Path(txn["mod"])
    staged_glb = folder / "preview.glb"
    try:
        if not staged_blend.is_file() or staged_blend.stat().st_size == 0:
            raise EditError("The save did not finish writing; the previous edit was kept.")
        try:
            json.loads((staged_mod / "mod.json").read_text("utf-8"))
        except (OSError, ValueError) as exc:
            raise EditError(f"The export did not finish ({exc}); the previous edit was kept.")
        _check_holder(edits, name)
        if base_revision and revision(edits, mods, name) != base_revision:
            raise EditError("This custom outfit was saved elsewhere after this window opened it; the save was "
                            "not applied (your changes are still in this window).")
        export_preview(staged_glb)  # before anything is published
        current_mod = mods / name
        changed = _folder_digest(current_mod) != _folder_digest(staged_mod)
        pairs = [(staged_blend, edits / f"{name}.blend"), (staged_glb, edits / f"{name}.glb")]
        if changed:
            mods.mkdir(parents=True, exist_ok=True)
            pairs.append((staged_mod, current_mod))
        _publish(pairs)
    except Exception:
        discard(txn)
        raise
    if not changed:
        shutil.rmtree(staged_mod, ignore_errors=True)
    shutil.rmtree(folder, ignore_errors=True)
    return {"revision": revision(edits, mods, name), "build_changed": changed}
