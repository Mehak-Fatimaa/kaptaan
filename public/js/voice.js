/**
 * Browser audio recorder using MediaRecorder API.
 * Records Urdu / Roman Urdu / English voice notes and converts to base64
 * for server-side Gemini Flash multimodal understanding.
 */

function pickSupportedMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || '');
      const commaIdx = dataUrl.indexOf(',');
      resolve(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl);
    };
    reader.onerror = () => reject(new Error('Audio file read nahi ho saki.'));
    reader.readAsDataURL(blob);
  });
}

export class VoiceRecorder {
  constructor() {
    this.mediaRecorder = null;
    this.stream = null;
    this.chunks = [];
    this.mimeType = '';
  }

  get isRecording() {
    return Boolean(this.mediaRecorder && this.mediaRecorder.state === 'recording');
  }

  async start() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Aap ka browser microphone support nahi karta.');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    this.mimeType = pickSupportedMimeType();
    this.chunks = [];

    this.mediaRecorder = this.mimeType
      ? new MediaRecorder(this.stream, { mimeType: this.mimeType })
      : new MediaRecorder(this.stream);

    this.mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };

    this.mediaRecorder.start(250);
  }

  stop() {
    return new Promise((resolve, reject) => {
      if (!this.mediaRecorder || this.mediaRecorder.state === 'inactive') {
        this._cleanupStream();
        reject(new Error('Recording active nahi thi.'));
        return;
      }

      const activeMime = this.mediaRecorder.mimeType || this.mimeType || 'audio/webm';

      this.mediaRecorder.onstop = async () => {
        try {
          const blob = new Blob(this.chunks, { type: activeMime });
          this._cleanupStream();
          if (blob.size < 400) {
            reject(new Error('Awaaz bohat choti thi — mic daba kar thora saaf bolein.'));
            return;
          }
          const audioBase64 = await blobToBase64(blob);
          resolve({
            audioBase64,
            mimeType: activeMime,
          });
        } catch (err) {
          this._cleanupStream();
          reject(err);
        }
      };

      this.mediaRecorder.stop();
    });
  }

  cancel() {
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.onstop = null;
      this.mediaRecorder.stop();
    }
    this._cleanupStream();
  }

  _cleanupStream() {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
    this.mediaRecorder = null;
    this.chunks = [];
  }
}
