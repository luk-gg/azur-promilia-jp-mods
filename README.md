# Azur Promilia (JP) mods by LUK.GG

![Modded launcher preview](/modded-launcher-preview.png)
![Wiki preview](/wiki-preview.png)

Mods for the Japanese PC client of Azur Promilia, including English localization, disabled camera transparency, and character appearance mods.

> [!WARNING]
> This is an unofficial fan project, not affiliated with Manjuu or Yostar. By proceeding, you acknowledge that you are using this software at your own risk and any contributors are not responsible for potential action taken against your account.

## Install/uninstall
Download and run [`windows-install-azuprojp-mods.bat`](windows-install-azuprojp-mods.bat). This script downloads files from this repo to `%LOCALAPPDATA%\luk-mods\azur-promilia-jp` and adds a Mods button to the game launcher.

To remove all mods and revert the game to its original state, use **Remove all mods** in the Mods window or run [`windows-remove-azuprojp-mods.bat`](windows-remove-azuprojp-mods.bat).

Linux / Steam Deck (untested): run `sh linux-install-azuprojp-mods.sh` (or `linux-remove-azuprojp-mods.sh`); it runs the same scripts inside the launcher's Proton/Wine prefix.

## Troubleshooting
### Mods button disappeared after a launcher update
If the Mods button disappears after a launcher update, re-run the installation .bat file.

### "Couldn't check" for updates (installs older than v0.6.0)
Installs from before v0.6.0 can no longer update themselves. Download and run [`windows-install-azuprojp-mods.bat`](windows-install-azuprojp-mods.bat) again; your settings are kept.

### Mods stopped working or the launcher UI shows a warning/error
Try checking for updates, otherwise try removing all mods with [`windows-remove-azuprojp-mods.bat`](windows-remove-azuprojp-mods.bat) and then reinstalling them. If that doesn't work, contact us on [discord](https://discord.gg/luk-gg) and include `log.txt` from `%LOCALAPPDATA%\luk-mods\azur-promilia-jp` (Open mods folder in the Mods window).

## How it works
- Since the launcher is made with Electron, we can modify the launcher and execute our own JavaScript with it to modify and repack game bundles.
- Mods only edit files in the game's download cache (`AzurPromiliaJP_Data\.res`). Every build starts
  from the originals, saved in `data\backups` (or downloaded from the game's servers if a file was
  changed elsewhere), so the original game is always one click away.
- Updates come straight from this repository's `main` branch, and every file is checked against git's hash of it. `main` is protected: translation CSV changes can be merged by any collaborator, everything else (code) needs the publisher's review.

## Contributing
See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits
**Special thanks to [aruraune](https://github.com/aruraune)** for the English translation and the
research into the game's file formats. Code ported from
[ph1-st/ap-mod-launcher](https://github.com/ph1-st/ap-mod-launcher) and
[torikushiii/AzurPromiliaEnglish](https://github.com/torikushiii/AzurPromiliaEnglish) (MIT); see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Other Azur Promilia translation projects worth a look:  
[ap-mixed-translation](https://github.com/aruraune/ap-mixed-translation),  
[Lani27](https://github.com/Lani27/azur-promilia-english-patch),  
[torikushiii](https://github.com/torikushiii/AzurPromiliaEnglish),  
[sickerine](https://github.com/sickerine/azurtl),  
[ph1-st](https://github.com/ph1-st/ap-mod-launcher),  
[KiboTL](https://github.com/KiboTL/text),  
[notnedar](https://github.com/notnedar/ruza-lang),  
[wadorudu](https://github.com/wadorudu/i18n),  
[kowa-lski](https://gitlab.com/kowa-lski/azur-en-patch).
