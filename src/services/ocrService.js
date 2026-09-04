import { config } from '../config/index.js';

/**
 * Google Cloud Vision DOCUMENT_TEXT_DETECTION — port of OcrService.cs
 */
export async function extractText(imageBytes) {
  if (!config.googleVisionApiKey?.trim()) {
    return { rawText: null, error: "OCR isn't configured yet - no Google Vision API key set." };
  }

  const requestBody = {
    requests: [
      {
        image: { content: Buffer.from(imageBytes).toString('base64') },
        features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
      },
    ],
  };

  let res;
  try {
    const url = `https://vision.googleapis.com/v1/images:annotate?key=${config.googleVisionApiKey}`;
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });
  } catch (ex) {
    return { rawText: null, error: `Could not reach the OCR service: ${ex.message}` };
  }

  const body = await res.text();
  if (!res.ok) {
    try {
      const errDoc = JSON.parse(body);
      if (errDoc?.error?.message) return { rawText: null, error: errDoc.error.message };
    } catch {
      /* fall through */
    }
    return { rawText: null, error: `OCR service returned an error (${res.status}).` };
  }

  const doc = JSON.parse(body);
  const firstResponse = doc.responses?.[0];
  if (!firstResponse) return { rawText: null, error: 'OCR failed.' };

  if (firstResponse.error) {
    return {
      rawText: null,
      error: firstResponse.error.message || 'OCR failed.',
    };
  }

  const annotations = firstResponse.textAnnotations;
  if (!annotations || annotations.length === 0) {
    return { rawText: '', error: null };
  }

  return { rawText: annotations[0].description || '', error: null };
}
