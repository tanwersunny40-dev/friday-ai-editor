export const YOUTUBE_UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024;

export function getUploadedByteCount(rangeHeader) {
  if (!rangeHeader) return 0;
  const match = /^bytes=0-(\d+)$/i.exec(String(rangeHeader).trim());
  return match ? Number(match[1]) + 1 : 0;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readFailure(response) {
  let detail = "";
  try { detail = (await response.text()).slice(0, 500); } catch {}
  const error = new Error("YouTube chunk upload failed (" + response.status + ")" + (detail ? ": " + detail : ""));
  error.retryable = response.status >= 500 || response.status === 429;
  return error;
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
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 8) {
    throw new Error("Upload retry count must be between 0 and 8.");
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

  // Session-status requests can fail independently of chunk requests. Retry
  // transient network/server failures too, otherwise a recoverable upload is
  // abandoned before the next byte range can be determined.
  const querySessionWithRetry = async () => {
    let attempt = 0;
    while (true) {
      try {
        return await querySession();
      } catch (error) {
        const retryable = error?.retryable === true || error instanceof TypeError;
        if (!retryable || attempt >= maxRetries) throw error;
        attempt += 1;
        await wait(Math.min(1000 * (2 ** (attempt - 1)), 8000));
      }
    }
  };

  offset = await querySessionWithRetry();
  if (offset > total) throw new Error("YouTube reported more uploaded bytes than the file contains.");
  onProgress(offset, total);

  while (offset < total && !completedResponse) {
    const chunkStart = offset;
    const endExclusive = Math.min(chunkStart + chunkSize, total);
    let attempt = 0;
    let chunkAccepted = false;

    while (!chunkAccepted && !completedResponse) {
      const chunk = videoBlob.slice(offset, endExclusive);
      if (!chunk.size) throw new Error("YouTube upload made no progress; the next chunk is empty.");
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
          chunkAccepted = true;
          onProgress(total, total);
          break;
        }
        if (response.status === 308) {
          const nextOffset = getUploadedByteCount(response.headers.get("Range"));
          if (nextOffset < offset || nextOffset > endExclusive) {
            throw new Error("YouTube returned an inconsistent upload range.");
          }
          if (nextOffset === offset) {
            const error = new Error("YouTube has not acknowledged this upload chunk yet.");
            error.retryable = true;
            throw error;
          }
          offset = nextOffset;
          chunkAccepted = true;
          onProgress(offset, total);
          break;
        }
        throw await readFailure(response);
      } catch (error) {
        const retryable = error?.retryable === true || error instanceof TypeError;
        if (!retryable || attempt >= maxRetries) throw error;
        attempt += 1;
        await wait(Math.min(1000 * (2 ** (attempt - 1)), 8000));
        const serverOffset = await querySessionWithRetry();
        if (serverOffset > total || serverOffset < offset) {
          throw new Error("YouTube returned an invalid upload offset while recovering the session.");
        }
        offset = serverOffset;
        onProgress(offset, total);
        // If only part of this chunk was accepted, retry the remainder of
        // the same chunk up to its original end. Start a new chunk only after
        // the server has acknowledged the whole current range.
        if (offset >= endExclusive) chunkAccepted = true;
      }
    }
  }

  if (completedResponse) {
    const result = await completedResponse.json();
    if (!result.id) throw new Error("YouTube upload response did not contain a video ID.");
    return result;
  }

  const finalOffset = await querySessionWithRetry();
  if (completedResponse) {
    const result = await completedResponse.json();
    if (!result.id) throw new Error("YouTube upload response did not contain a video ID.");
    return result;
  }
  if (finalOffset !== total) throw new Error("YouTube upload stopped at " + finalOffset + " of " + total + " bytes.");
  throw new Error("YouTube has all video bytes but did not return the completed video record. Check YouTube Studio before retrying.");
}
