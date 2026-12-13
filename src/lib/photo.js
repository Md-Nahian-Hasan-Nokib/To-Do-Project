// Shrinks a photo before it is sent to the AI: at most 1600 px on its longest side, as JPEG.
// A phone photo of a notice is usually 3-6 MB; this makes it a few hundred KB and keeps the text readable.

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const MAX_SIDE = 1600;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
    image.src = url;
  });
}

/** Resolves to the photo as base64 JPEG (no "data:" prefix), or { error } with a message to show. */
export async function photoToBase64(file) {
  if (!file) return { error: 'Choose a photo first.' };
  if (!/^image\//.test(file.type)) return { error: 'That isn’t a photo. Choose a JPEG, PNG or WebP image.' };
  if (file.size > MAX_PHOTO_BYTES) return { error: 'That photo is larger than 15 MB. Choose a smaller one.' };
  let image;
  try { image = await loadImage(file); } catch { return { error: 'That photo couldn’t be opened. Try a JPEG or PNG.' }; }
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth || 1, image.naturalHeight || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((image.naturalWidth || 1) * scale));
  canvas.height = Math.max(1, Math.round((image.naturalHeight || 1) * scale));
  const context = canvas.getContext('2d');
  if (!context) return { error: 'Your browser couldn’t prepare the photo.' };
  context.fillStyle = '#fff'; // Transparent PNGs become white, not black.
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return base64 ? { base64 } : { error: 'Your browser couldn’t prepare the photo.' };
}
