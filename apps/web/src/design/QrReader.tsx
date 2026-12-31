import { useEffect, useRef, useState } from 'react';
import { Button } from './Form.tsx';
import { Problem } from './Notice.tsx';

/** Reads a QR code from a picture or a video frame, on this device. The picture is not sent anywhere. */
async function read(source: CanvasImageSource, width: number, height: number, longest: number): Promise<string | undefined> {
  const { default: loaded } = await import('jsqr');
  const decode = typeof loaded === 'function' ? loaded : (loaded as unknown as { default: typeof loaded }).default;
  const scale = Math.min(1, longest / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return decode(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data;
}

/**
 * Camera first, photo as the fallback. `onText` gets everything it reads.
 * `paused` keeps the camera open but stops reading, so the next scan starts at once.
 */
export function QrReader({ onText, onStart, paused = false, disabled = false, detail = 640 }: {
  onText: (text: string) => void; onStart?: () => void; paused?: boolean; disabled?: boolean; /** Longest side read, in pixels. Dense codes need more. */ detail?: number;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState('');
  const latest = useRef({ onText, paused });
  useEffect(() => { latest.current = { onText, paused }; });

  useEffect(() => {
    if (!scanning) return;
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const look = async () => {
      const v = video.current;
      if (stopped || !v) return;
      const text = v.videoWidth && !latest.current.paused ? await read(v, v.videoWidth, v.videoHeight, detail).catch(() => undefined) : undefined;
      if (stopped) return;
      if (text && !latest.current.paused) latest.current.onText(text);
      timer = setTimeout(() => void look(), 200);
    };
    (async () => {
      if (!navigator.mediaDevices) throw new Error();
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } });
      if (stopped || !video.current) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.current.srcObject = stream;
      await video.current.play();
      await look();
    })().catch(() => {
      if (stopped) return;
      setScanning(false);
      setProblem('The camera could not be opened. Allow it in your browser, or choose a photo of the code.');
    });
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [scanning, detail]);

  async function photo(file: File | undefined) {
    if (!file) return;
    setProblem('');
    onStart?.();
    try {
      const image = await createImageBitmap(file);
      const text = await read(image, image.width, image.height, 1600);
      if (text) onText(text);
      else setProblem('No code was found in that photo. Try a closer, sharper one.');
    } catch { setProblem('That file could not be read as a photo.'); }
  }

  return (
    <div className="space-y-4">
      <Problem message={problem} />
      {scanning && <video ref={video} playsInline muted aria-label="Camera" className="w-full max-w-md rounded border border-line" />}
      <div className="flex flex-wrap items-center gap-4">
        <Button tone="main" className="min-h-11" disabled={disabled} onClick={() => { setProblem(''); onStart?.(); setScanning(!scanning); }}>{scanning ? 'Stop camera' : 'Scan with camera'}</Button>
        <label className={`flex min-h-11 items-center rounded border border-line px-4 text-sm focus-within:outline-2 focus-within:outline-ember ${disabled ? 'opacity-50' : 'cursor-pointer hover:border-muted'}`}>
          Choose a photo of the code
          <input type="file" accept="image/*" className="sr-only" disabled={disabled} onChange={(e) => { void photo(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      </div>
    </div>
  );
}
