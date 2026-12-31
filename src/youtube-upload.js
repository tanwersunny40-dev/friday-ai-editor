export const YOUTUBE_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024;

export function getUploadedByteCount(rangeHeader) {
  if (!rangeHeader) return 0;
  const match = /^bytes=0-(\\d+)$/i.exec(String(rangeHeader).trim());
  return match ? Number(match[1]) + 1 : 0;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readFailure(response) {
  let detail = "";
  try { detail = (await response.text()).slice(0, 500); } catch {}
  return new Error("YouTube chunk upload failed (" + response.status + ")" + (detail ? ": " + detail : ""));
}

export async function uploadResumableVideo({
  uploadUrl,
  videoBlob,
  fetchImpl = fetch,
  onProgress = () => {},
  chunkSize = YOUTUBE_UPLOAD_CHUNK_SIZE,
  maxRetries = 4
}) {
  if (!uploadUrl || !videoBlob || !Number.isFinite(videoBlob.size) || videoBlob.size <= 0) {
    throw new Error("A valid resumable upload URL and non-empty video file are required.");
  }
  if (!Number.isInteger(chunkSize) || chunkSize < 256 * 1024 || chunkSize % (256 * 1024) !== 0) {
    throw new Error("YouTube upload chunk size must be a multiple of 256 KB.");
  }

  const total = videoBlob.size;
  let offset = 0;
  let completedResponse = null;

  const querySession = async () => {
    const response = await fetchImpl(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Range": "bytes */" + total
      },
      body: new Blob([])
    });
    if (response.status === 200 || response.status === 201) {
      completedResponse = response;
      return total;
    }
    if (response.status !== 308) throw await readFailure(response);
    return getUploadedByteCount(response.headers.get("Range"));
  };

  while (offset < total && !completedResponse) {
    const endExclusive = Math.min(offset + chunkSize, total);
    const chunk = videoBlob.slice(offset, endExclusive);
    let attempt = 0;
    let accepted = false;

    while (!accepted && !completedResponse) {
      try {
        const response = await fetchImpl(uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Type": "video/mp4",
            "Content-Range": "bytes " + offset + "-" + (endExclusive - 1) + "/" + total
          },
          body: chunk
        });

        if (response.status === 200 || response.status === 201) {
          completedResponse = response;
          offset = total;
          accepted = true;
          onProgress(total, total);
          break;
        }
        if (response.status === 308) {
          const nextOffset = getUploadedByteCount(response.headers.get("Range"));
          if (nextOffset <= offset || nextOffset > endExclusive) {
            throw new Error("YouTube returned an invalid upload range. The upload session may be inconsistent.");
          }
          offset = nextOffset;
          accepted = true;
          onProgress(offset, total);
          break;
        }
        if (response.status >= 500 || response.status === 429) {
          throw await readFailure(response);
        }
        throw await readFailure(response);
      } catch (error) {
        if (attempt >= maxRetries) throw error;
        attempt += 1;
        await wait(Math.min(1000 * (2 ** (attempt - 1)), 8000));
        offset = await querySession();
        onProgress(offset, total);
        accepted = offset >= endExclusive;
      }
    }
  }

  if (completedResponse) {
    const result = await completedResponse.json();
    if (!result.id) throw new Error("YouTube upload response did not contain a video ID.");
    return result;
  }

  // A final 308 is not success. Confirm completion through the resumable session.
  const finalOffset = await querySession();
  if (completedResponse) {
    const result = await completedResponse.json();
    if (!result.id) throw new Error("YouTube upload response did not contain a video ID.");
    return result;
  }
  if (finalOffset !== total) throw new Error("YouTube upload stopped at " + finalOffset + " of " + total + " bytes.");
  throw new Error("YouTube has all video bytes but did not return the completed video record. Check YouTube Studio before retrying.");
}
