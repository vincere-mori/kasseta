<a href="https://vincere-mori.github.io/kasseta/en/">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/vincere-mori/kasseta/main/assets/cover-en.png">
    <img src="assets/kasseta-en.gif" width="100%" alt="Kasseta. Get the browser extension">
  </picture>
</a>

[Русский](README.md) / English

Kasseta is a free video downloader for RUTUBE, VK Video and YouTube. Save a video with sound as MP4 or extract the audio as MP3. Your browser processes the file on your computer. Kasseta uses Russian if your browser is in Russian and English otherwise.

| Browser | Installation |
| --- | --- |
| [**Firefox**](https://addons.mozilla.org/en-US/firefox/addon/kasseta/) | Open the listing in Firefox 142 or later and click **Add to Firefox**. If the listing is unavailable, [install the signed extension from our website](https://vincere-mori.github.io/kasseta/kasseta-firefox.xpi). |
| [**Chrome and Yandex Browser (1.2.26)**](https://vincere-mori.github.io/kasseta/kasseta-chromium.zip) | Extract the ZIP. Open the extensions page, enable Developer mode, click **Load unpacked** and select the folder. [Installation guide](https://vincere-mori.github.io/kasseta/en/#installation) |

## Download a video

1. Open the video and click the orange cassette in your browser’s extensions menu.
2. Check the link. If the field is empty, paste the video URL.
3. Choose a quality and click **Download MP4**. For sound only, select **Audio** and click **Download MP3**.

<p align="center">
  <img src="assets/video-en.png" width="46%" alt="MP4 video with a choice of resolutions up to 1080p">
  <img src="assets/audio-en.png" width="46%" alt="MP3 audio with a choice of bitrates">
</p>

The download continues in the background. Click the Kasseta icon again to check progress or cancel. The finished file appears in your browser’s downloads.

### YouTube in Firefox

Open the video, leave **Fast** selected and click **Download MP4**. If a ready-made MP4 isn't available, Kasseta opens a muted tab. Leave it open. Kasseta skips ahead, retries missing sections and closes the tab when done.

On YouTube, click **Turbo** above the cassette, then **Download MP4**. For videos of 5 minutes or longer, Kasseta can download two sections in parallel in two muted tabs. This uses more power. Click **Cancel** once to stop both tabs.

If your player can't open the MP4, drag the file into Firefox. For Windows or a TV, choose **H.264** before downloading. Conversion takes extra time if YouTube sends a different format.

**From tab** reloads the current tab and saves the video as you watch. Leave enough disk space for the downloaded parts and the finished file.

If you already have a UMP file, click **Convert a UMP file to MP4** and select it. The file must contain complete, unencrypted video and audio tracks. Kasseta saves an MP4 with H.264 video and AAC audio.

## Supported videos

| Site | What works |
| --- | --- |
| RUTUBE | Public videos, Shorts and past broadcasts |
| VK Video | Videos and clips with downloads enabled |
| YouTube | Videos and Shorts with a direct file or stream. Firefox can also save videos when the player loads both tracks in full |

If YouTube requires sign-in, Kasseta retries using your YouTube session in this browser. If asked to verify, open the video on YouTube and complete the check.

Live streams, paid videos and protected content are unavailable.

[Report a problem](https://github.com/vincere-mori/kasseta/issues/new)
