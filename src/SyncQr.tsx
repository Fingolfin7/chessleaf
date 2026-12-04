import { useEffect, useRef, useState } from "react";

/** What the computer's code holds: where to reach it and the pairing code. */
export function pairingLink(address: string, code: string) {
  return `chessleaf://pair?${new URLSearchParams({ address, code })}`;
}

/** The address and code in a scanned pairing link, or null for anything else. */
export function readPairingLink(text: string): { address: string; code: string } | null {
  const match = /^chessleaf:\/\/pair\?(.*)$/i.exec(text.trim());
  if (!match) return null;
  const params = new URLSearchParams(match[1]);
  const address = params.get("address")?.trim();
  const code = params.get("code")?.trim();
  return address && code ? { address, code } : null;
}

/** The computer's pairing details as a QR code for the phone to scan. */
export function PairingCode({ address, code }: { address: string; code: string }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let current = true;
    import("qrcode")
      .then((qr) => qr.toString(pairingLink(address, code), { type: "svg", margin: 2, errorCorrectionLevel: "M" }))
      .then((drawn) => current && setSvg(drawn))
      .catch(() => current && setSvg(""));
    return () => {
      current = false;
    };
  }, [address, code]);
  if (!svg) return null;
  return (
    <img
      className="sync-qr"
      alt="QR code for pairing a phone"
      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
    />
  );
}

/** Point the phone's camera at the computer's code; reports the first pairing link it reads. */
export function PairingScanner({ onFound, onCancel }: { onFound: (found: { address: string; code: string }) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState("");
  const [unrelated, setUnrelated] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });

    (async () => {
      try {
        const [{ default: jsQR }, media] = await Promise.all([
          import("jsqr"),
          navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false }),
        ]);
        stream = media;
        if (stopped || !video.current) return media.getTracks().forEach((track) => track.stop());
        video.current.srcObject = media;
        await video.current.play();
        let last = 0;
        const look = (time: number) => {
          if (stopped) return;
          frame = requestAnimationFrame(look);
          const shown = video.current;
          // A few looks a second are plenty, and leave the phone cool.
          if (!shown || !context || time - last < 150 || !shown.videoWidth) return;
          last = time;
          const scale = Math.min(1, 720 / Math.max(shown.videoWidth, shown.videoHeight));
          canvas.width = Math.round(shown.videoWidth * scale);
          canvas.height = Math.round(shown.videoHeight * scale);
          context.drawImage(shown, 0, 0, canvas.width, canvas.height);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          const read = jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "dontInvert" });
          if (!read) return;
          const found = readPairingLink(read.data);
          if (found) {
            stopped = true;
            onFound(found);
          } else setUnrelated(true);
        };
        frame = requestAnimationFrame(look);
      } catch (error) {
        const name = error instanceof DOMException ? error.name : "";
        setProblem(
          name === "NotAllowedError" || name === "SecurityError"
            ? "Chessleaf needs the camera to scan the code. Allow it in the phone's settings, or type the address and code instead."
            : "The camera could not be opened. Type the address and code instead.",
        );
      }
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [onFound]);

  return (
    <div className="sync-scanner">
      {problem ? (
        <p className="settings-error" role="alert">
          {problem}
        </p>
      ) : (
        <>
          <video ref={video} muted playsInline aria-label="Camera view" />
          <p role="status">
            {unrelated ? "That is not a Chessleaf pairing code. " : ""}
            Point the camera at the code in Chessleaf’s Settings on your computer.
          </p>
        </>
      )}
      <button type="button" onClick={onCancel}>
        {problem ? "Close" : "Cancel"}
      </button>
    </div>
  );
}
