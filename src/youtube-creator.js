import { uploadResumableVideo } from "./youtube-upload.js";

const GOOGLE_IDENTITY_SCRIPT = "https://accounts.google.com/gsi/client";
const REQUIRED_SCOPE = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube";
let accessToken = "";
let tokenClient = null;
let thumbnailBlob = null;
let thumbnailSourceBlob = null;
let thumbnailUrl = "";
let uploadedVideoId = "";
let uploadedBlob = null;
let uploadSessionUrl = "";
let uploadSessionBlob = null;

const byId = (id) => document.getElementById(id);
const make = (tag, attributes = {}, text = "") => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === "className") node.className = value;
    else if (key === "hidden") node.hidden = Boolean(value);
    else node.setAttribute(key, value);
  }
  if (text) node.textContent = text;
  return node;
};
const setStatus = (message) => {
  const node = byId("fridayYoutubeStatus");
  if (node) node.textContent = message;
};

function loadGoogleIdentity() {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve();
    const existing = document.querySelector('script[data-friday-google-identity]');
    if (existing) {
      existing.addEventListener("load", resolve, { once: true });
      existing.addEventListener("error", () => reject(new Error("Google sign-in library could not load.")), { once: true });
      return;
    }
    const script = make("script", { src: GOOGLE_IDENTITY_SCRIPT, async: "", defer: "" });
    script.dataset.fridayGoogleIdentity = "true";
    script.onload = resolve;
    script.onerror = () => reject(new Error("Google sign-in library could not load. Check internet access."));
    document.head.appendChild(script);
  });
}

function getAccessToken(clientId) {
  return loadGoogleIdentity().then(() => new Promise((resolve, reject) => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: REQUIRED_SCOPE,
      callback: (response) => {
        if (response.error) {
          reject(new Error(response.error_description || response.error));
          return;
        }
        if (!response.access_token) {
          reject(new Error("Google did not return an access token."));
          return;
        }
        accessToken = response.access_token;
        resolve(accessToken);
      }
    });
    tokenClient.requestAccessToken({ prompt: "consent" });
  }));
}

async function apiRequest(url, options = {}) {
  if (!accessToken) throw new Error("Connect your YouTube account again; the session token is missing or expired.");
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.headers || {}), Authorization: "Bearer " + accessToken }
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 700);
    throw new Error("YouTube API returned " + response.status + (detail ? ": " + detail : ""));
  }
  return response;
}

function makeThumbnail(source, title) {
  return new Promise((resolve, reject) => {
    const draw = (image) => {
      try {
        const width = image.videoWidth || image.naturalWidth || image.width;
        const height = image.videoHeight || image.naturalHeight || image.height;
        if (!width || !height) throw new Error("Thumbnail source frame is not ready.");
        const canvas = document.createElement("canvas");
        canvas.width = 1280;
        canvas.height = 720;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("This browser cannot create a thumbnail canvas.");
        const scale = Math.max(1280 / width, 720 / height);
        const drawWidth = width * scale;
        const drawHeight = height * scale;
        context.drawImage(image, (1280 - drawWidth) / 2, (720 - drawHeight) / 2, drawWidth, drawHeight);
        const shade = context.createLinearGradient(0, 390, 0, 720);
        shade.addColorStop(0, "rgba(0,0,0,0)");
        shade.addColorStop(1, "rgba(0,0,0,.88)");
        context.fillStyle = shade;
        context.fillRect(0, 0, 1280, 720);
        // A null title means "return a clean video frame". This is used
        // before the user-selected title is rendered, avoiding a baked-in
        // NEW VIDEO placeholder underneath the actual title.
        if (title !== null) {
          const words = (title || "NEW VIDEO").trim().slice(0, 70).split(/\s+/);
          const lines = [];
          let line = "";
          context.font = "900 62px Arial";
          for (const word of words) {
            const candidate = line ? line + " " + word : word;
            if (context.measureText(candidate).width > 1120 && line) {
              lines.push(line);
              line = word;
            } else line = candidate;
          }
          if (line) lines.push(line);
          const shown = lines.slice(-2);
          context.textAlign = "center";
          context.textBaseline = "middle";
          context.font = "900 62px Arial";
          shown.forEach((text, index) => {
            const y = 590 + (index - (shown.length - 1) / 2) * 76;
            context.lineWidth = 9;
            context.strokeStyle = "rgba(0,0,0,.9)";
            context.strokeText(text, 640, y, 1120);
            context.fillStyle = "#fff";
            context.fillText(text, 640, y, 1120);
          });
        }
        const encode = (quality) => canvas.toBlob((blob) => {
          if (!blob) reject(new Error("Thumbnail image could not be encoded."));
          else if (blob.size > 2 * 1024 * 1024 && quality > 0.55) encode(quality - 0.1);
          else if (blob.size > 2 * 1024 * 1024) reject(new Error("Thumbnail is still larger than YouTube's 2 MB limit."));
          else resolve(blob);
        }, "image/jpeg", quality);
        encode(0.86);
      } catch (error) {
        reject(error);
      }
    };
    if (typeof source === "string") {
      const image = new Image();
      image.onload = () => draw(image);
      image.onerror = () => reject(new Error("Could not load the selected video frame."));
      image.src = source;
    } else if (source) draw(source);
    else reject(new Error("No thumbnail frame is available. Select a video and analyze it first."));
  });
}

async function frameFromEditedBlob(blob) {
  if (!blob || !blob.size) throw new Error("Edited MP4 is not available. Export in Friday, then select the saved MP4 if using Android native export.");
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Edited video frame loading timed out.")), 20000);
      video.addEventListener("loadedmetadata", () => { clearTimeout(timeout); resolve(); }, { once: true });
      video.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("Browser could not decode the edited MP4 for thumbnail creation.")); }, { once: true });
      video.load();
    });
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (!duration) throw new Error("Edited MP4 has no readable duration.");
    const seekTo = Math.min(Math.max(duration * 0.35, 0.1), Math.max(0, duration - 0.1));
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out seeking to the thumbnail frame.")), 15000);
      video.addEventListener("seeked", () => { clearTimeout(timeout); resolve(); }, { once: true });
      video.addEventListener("error", () => { clearTimeout(timeout); reject(new Error("Could not decode the selected thumbnail frame.")); }, { once: true });
      video.currentTime = seekTo;
    });
    return await makeThumbnail(video, null);
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

function buildPanel({ getOutputBlob, getThumbnailSource, getSourceName, getStyle }) {
  if (byId("fridayYoutubeCreator")) return;
  const anchor = byId("download")?.closest(".panel");
  if (!anchor) throw new Error("Friday export panel was not found; YouTube Creator was not mounted.");

  const panel = make("section", { className: "panel", id: "fridayYoutubeCreator" });
  panel.append(make("h2", {}, "9. YouTube Creator — Approval Required"));
  panel.append(make("p", { className: "hint" },
    "Friday prepares the thumbnail and upload details. The edited video uploads as PRIVATE first. Public/Unlisted publishing always needs a separate confirmation."));

  const clientId = make("input", { id: "fridayYoutubeClientId", type: "text", placeholder: "Google OAuth Web Client ID", autocomplete: "off" });
  const title = make("input", { id: "fridayYoutubeTitle", type: "text", maxlength: "100", placeholder: "YouTube title (max 100 characters)" });
  const description = make("textarea", { id: "fridayYoutubeDescription", rows: "4", maxlength: "5000", placeholder: "Video description (max 5,000 characters)" });
  const tags = make("input", { id: "fridayYoutubeTags", type: "text", placeholder: "anime, highlights, edit (comma separated)" });
  const category = make("select", { id: "fridayYoutubeCategory" });
  [["1","Film & Animation"],["20","Gaming"],["22","People & Blogs"],["23","Comedy"],["24","Entertainment"],["10","Music"]].forEach(([value, label]) => category.append(make("option", { value }, label)));
  const visibility = make("select", { id: "fridayYoutubeVisibility" });
  [["private","Private"],["unlisted","Unlisted"],["public","Public"]].forEach(([value, label]) => visibility.append(make("option", { value }, label)));

  const addField = (labelText, control) => {
    const wrapper = make("div", { className: "friday-youtube-field" });
    wrapper.append(make("label", {}, labelText), control);
    panel.append(wrapper);
  };
  addField("Google OAuth Web Client ID", clientId);
  addField("Video Title", title);
  addField("Description", description);
  addField("Tags (comma separated)", tags);
  addField("YouTube Category", category);
  addField("Visibility after separate approval", visibility);

  const suggestion = make("button", { type: "button", id: "fridayYoutubeSuggest" }, "Suggest Title, Description & Tags");
  const thumbnail = make("img", { id: "fridayYoutubeThumbnail", alt: "YouTube thumbnail preview" });
  thumbnail.hidden = true;
  thumbnail.style.cssText = "display:block;width:100%;max-width:640px;aspect-ratio:16/9;object-fit:cover;border-radius:10px;margin:12px 0";
  const createThumbnail = make("button", { type: "button", id: "fridayYoutubeMakeThumbnail" }, "Create 1280×720 Thumbnail");
  const downloadThumbnail = make("a", { id: "fridayYoutubeDownloadThumbnail", hidden: "" }, "Download Thumbnail JPG");
  downloadThumbnail.style.cssText = "display:block;margin:10px 0;color:#d4ceff";
  const chooseFile = make("input", { id: "fridayYoutubeFinalFile", type: "file", accept: "video/mp4,video/*" });
  const chooseFileLabel = make("label", { className: "upload" }, "Choose Final Edited MP4 (needed after Android native export)");
  chooseFileLabel.append(chooseFile);
  const connect = make("button", { type: "button", id: "fridayYoutubeConnect" }, "Connect YouTube Account");
  // Wait for Google's identity script before enabling Connect. This lets the
  // OAuth popup be opened synchronously from the user's click (required by
  // mobile browsers' popup/user-activation rules).
  connect.disabled = true;
  const upload = make("button", { type: "button", id: "fridayYoutubeUpload" }, "I Approve — Upload as PRIVATE");
  const retryThumbnail = make("button", { type: "button", id: "fridayYoutubeRetryThumbnail" }, "Retry Thumbnail Upload");
  retryThumbnail.disabled = true;
  upload.disabled = true;
  const publish = make("button", { type: "button", id: "fridayYoutubePublish" }, "I Approve — Set Selected Visibility");
  publish.disabled = true;
  const status = make("p", { id: "fridayYoutubeStatus", role: "status", "aria-live": "polite" },
    "Connect your Google account to prepare YouTube upload. OAuth Client ID is created in Google Cloud Console.");
  panel.append(suggestion, createThumbnail, thumbnail, downloadThumbnail, chooseFileLabel, connect, upload, retryThumbnail, publish, status);
  anchor.insertAdjacentElement("afterend", panel);
  loadGoogleIdentity().then(() => {
    connect.disabled = false;
    setStatus("Google sign-in is ready. Connect your YouTube account when you are ready.");
  }).catch((error) => {
    connect.disabled = true;
    setStatus("Google sign-in could not load: " + (error?.message || error) + ". Check internet access and reload Friday.");
  });

  suggestion.addEventListener("click", () => {
    const sourceName = (getSourceName() || "My Video").replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    const style = getStyle() || "mixed";
    const styleLabel = style === "mixed" ? "Highlights" : style.charAt(0).toUpperCase() + style.slice(1) + " Moments";
    title.value = (sourceName + " | " + styleLabel).slice(0, 100);
    description.value = "Watch " + styleLabel.toLowerCase() + " from " + sourceName + ".\n\nEdited with Friday AI.\n\nSubscribe for more videos.";
    const baseTags = ["Friday AI", "video edit", "highlights", style, "video editing"];
    tags.value = [...new Set(baseTags)].join(", ");
    setStatus("Draft metadata suggested from the source filename and selected edit style. Review and correct it before upload.");
  });

  createThumbnail.addEventListener("click", async () => {
    try {
      // Always take the thumbnail from the FINAL edited MP4, never from the
      // original source preview. Android native exports must be selected above.
      const finalBlob = uploadedBlob || await getOutputBlob();
      if (!finalBlob) throw new Error("Export the final video or choose the saved Android MP4 first.");
      thumbnailBlob = null;
      thumbnailSourceBlob = null;
      thumbnailBlob = await frameFromEditedBlob(finalBlob);
      // Re-render the selected title over the decoded edited-video frame.
      if (title.value.trim()) {
        const url = URL.createObjectURL(thumbnailBlob);
        try {
          const image = await new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error("Could not prepare thumbnail title overlay."));
            img.src = url;
          });
          thumbnailBlob = await makeThumbnail(image, title.value);
        } finally { URL.revokeObjectURL(url); }
      }
      if (thumbnailUrl) URL.revokeObjectURL(thumbnailUrl);
      thumbnailSourceBlob = finalBlob;
      thumbnailUrl = URL.createObjectURL(thumbnailBlob);
      thumbnail.src = thumbnailUrl;
      thumbnail.hidden = false;
      downloadThumbnail.href = thumbnailUrl;
      downloadThumbnail.download = "Friday-YouTube-Thumbnail.jpg";
      downloadThumbnail.hidden = false;
      setStatus("Thumbnail ready (1280×720 JPEG). Review it before uploading.");
    } catch (error) {
      setStatus("Thumbnail failed: " + (error?.message || error));
    }
  });

  chooseFile.addEventListener("change", () => {
    uploadedBlob = chooseFile.files?.[0] || null;
    // A thumbnail must always belong to the exact final MP4 selected for upload.
    thumbnailBlob = null;
    thumbnailSourceBlob = null;
    if (thumbnailUrl) URL.revokeObjectURL(thumbnailUrl);
    thumbnailUrl = "";
    thumbnail.hidden = true;
    downloadThumbnail.hidden = true;
    retryThumbnail.disabled = true;
    if (uploadedBlob && !/\.mp4$/i.test(uploadedBlob.name || "") && uploadedBlob.type !== "video/mp4") {
      uploadedBlob = null;
      chooseFile.value = "";
      setStatus("Please choose an edited MP4 file. Friday uploads MP4 exports only.");
      return;
    }
    setStatus(uploadedBlob ? "Final video selected: " + uploadedBlob.name + " (" + Math.ceil(uploadedBlob.size / 1024 / 1024) + " MB)." : "No external final video selected.");
  });

  connect.addEventListener("click", () => {
    try {
      const id = clientId.value.trim();
      if (!id) throw new Error("Enter your Google OAuth Web Client ID first.");
      if (!window.google?.accounts?.oauth2) throw new Error("Google sign-in is not ready yet. Reload Friday and try again.");
      accessToken = "";
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: id,
        scope: REQUIRED_SCOPE,
        callback: (response) => {
          if (response.error) {
            accessToken = "";
            upload.disabled = true;
            setStatus("Google connection failed: " + (response.error_description || response.error));
            return;
          }
          if (!response.access_token) {
            accessToken = "";
            upload.disabled = true;
            setStatus("Google did not return an access token. Try connecting again.");
            return;
          }
          accessToken = response.access_token;
          upload.disabled = false;
          setStatus("YouTube account connected for this session. No video has been uploaded yet.");
        }
      });
      // Do not await here: requestAccessToken must run inside the click's
      // transient user activation or Android Chrome may block its popup.
      tokenClient.requestAccessToken({ prompt: "consent" });
    } catch (error) {
      accessToken = "";
      upload.disabled = true;
      setStatus("Google connection failed: " + (error?.message || error) + ". For Android app, use the GitHub Pages website in Chrome if Google blocks the embedded app origin.");
    }
  });

  upload.addEventListener("click", async () => {
    try {
      if (!accessToken) throw new Error("Connect your YouTube account first.");
      const videoBlob = uploadedBlob || await getOutputBlob();
      if (!videoBlob) throw new Error("Edited MP4 not found. Export in Friday first. After Android native export, choose the saved MP4 above.");
      // Keep the exact Blob object while a resumable session is active so a
      // retry can continue the same file instead of accidentally restarting it.
      if (!uploadedBlob) uploadedBlob = videoBlob;
      if (uploadedVideoId) throw new Error("This video was already uploaded privately. Use Retry Thumbnail Upload or check YouTube Studio; do not upload it again.");
      if (!thumbnailBlob) throw new Error("Create and review the thumbnail first.");
      if (thumbnailSourceBlob !== videoBlob) throw new Error("The selected final MP4 changed after thumbnail creation. Create a new thumbnail for this exact video.");
      const videoTitle = title.value.trim();
      if (!videoTitle || videoTitle.length > 100) throw new Error("Enter a title between 1 and 100 characters.");
      const videoDescription = description.value;
      if (videoDescription.length > 5000) throw new Error("Description must be 5,000 characters or fewer.");
      const videoTags = tags.value.split(",").map(tag => tag.trim()).filter(Boolean);
      if (videoTags.some(tag => tag.length > 30)) throw new Error("Each tag must be 30 characters or fewer.");
      if (!confirm("Upload this edited video and thumbnail to your YouTube account as PRIVATE? It will not be public yet.")) return;

      upload.disabled = true;
      publish.disabled = true;
      setStatus("Starting private YouTube upload...");
      const metadata = {
        snippet: {
          title: videoTitle,
          description: videoDescription,
          tags: videoTags.slice(0, 30),
          categoryId: category.value
        },
        status: { privacyStatus: "private" }
      };
      if (uploadSessionUrl && uploadSessionBlob !== videoBlob) {
        throw new Error("A previous upload session is still active for a different file. Reload Friday before starting a new upload.");
      }
      if (!uploadSessionUrl) {
        const init = await apiRequest("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
          method: "POST",
          headers: {
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": "video/mp4",
            "X-Upload-Content-Length": String(videoBlob.size)
          },
          body: JSON.stringify(metadata)
        });
        uploadSessionUrl = init.headers.get("Location") || "";
        uploadSessionBlob = videoBlob;
        if (!uploadSessionUrl) throw new Error("YouTube did not return a resumable upload URL.");
      }
      const result = await uploadResumableVideo({
        uploadUrl: uploadSessionUrl,
        videoBlob,
        onProgress: (sent, total) => {
          const percent = Math.floor((sent / total) * 100);
          setStatus("Uploading as PRIVATE: " + percent + "% (" + Math.ceil(sent / 1024 / 1024) + " / " + Math.ceil(total / 1024 / 1024) + " MB). Keep Friday open.");
        }
      });
      if (!result.id) throw new Error("YouTube upload response did not contain a video ID.");
      uploadedVideoId = result.id;
      uploadSessionUrl = "";
      uploadSessionBlob = null;
      upload.disabled = true;
      publish.disabled = false;
      retryThumbnail.disabled = false;
      setStatus("Video uploaded as PRIVATE. Uploading thumbnail separately...");
      try {
        await uploadThumbnail();
        setStatus("Upload complete. The video is PRIVATE. Check it in YouTube Studio; publishing still needs your separate approval.");
      } catch (thumbnailError) {
        setStatus("The video is safely uploaded as PRIVATE, but thumbnail upload failed: " + (thumbnailError?.message || thumbnailError) + ". Retry the thumbnail; do not upload the video again.");
      }
    } catch (error) {
      upload.disabled = !accessToken || Boolean(uploadedVideoId);
      retryThumbnail.disabled = !accessToken || !uploadedVideoId || !thumbnailBlob;
      setStatus("Upload failed: " + (error?.message || error));
    }
  });

  async function uploadThumbnail() {
    if (!uploadedVideoId || !thumbnailBlob) throw new Error("A private uploaded video and thumbnail are required.");
    await apiRequest("https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=" + encodeURIComponent(uploadedVideoId), {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: thumbnailBlob
    });
    retryThumbnail.disabled = true;
  }

  retryThumbnail.addEventListener("click", async () => {
    try {
      retryThumbnail.disabled = true;
      await uploadThumbnail();
      setStatus("Thumbnail uploaded successfully. The video remains PRIVATE until you separately approve publishing.");
    } catch (error) {
      retryThumbnail.disabled = false;
      setStatus("Thumbnail upload failed: " + (error?.message || error));
    }
  });

  publish.addEventListener("click", async () => {
    try {
      if (!accessToken || !uploadedVideoId) throw new Error("No private video from this session is ready to publish.");
      const target = visibility.value;
      if (!confirm("Final approval: change this YouTube video to " + target.toUpperCase() + "?")) return;
      publish.disabled = true;
      await apiRequest("https://www.googleapis.com/youtube/v3/videos?part=status", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: uploadedVideoId,
          status: { privacyStatus: target }
        })
      });
      setStatus("YouTube visibility changed to " + target.toUpperCase() + ".");
    } catch (error) {
      publish.disabled = false;
      setStatus("Publishing failed: " + (error?.message || error));
    }
  });
}

export function mountYoutubeCreator(options) {
  buildPanel(options);
}
