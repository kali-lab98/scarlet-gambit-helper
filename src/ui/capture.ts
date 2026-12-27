import type { PixelImage, VisionFrame } from '../vision/types';

export interface CapturedFrame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  screen: boolean;
  frame: VisionFrame | null;
  timestamp: number;
}

export interface GrabbedPayload {
  img: PixelImage;
  frame: VisionFrame | null;
  snapshot: CapturedFrame;
}

export class ScreenCapture {
  private cv: HTMLCanvasElement;
  private cx: CanvasRenderingContext2D;
  public stream: MediaStream | null = null;
  public video: HTMLVideoElement | null = null;
  public lastFrame: CapturedFrame | null = null;

  constructor() {
    this.cv = document.createElement('canvas');
    const ctx = this.cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not create 2D canvas context');
    this.cx = ctx;
  }

  /**
   * Capture a full-screen source, capping height at 1440px and stitching ultrawide edges + center.
   * Returns a fresh transferable buffer for the Vision Worker AND preserves a non-detached snapshot.
   */
  public grab(src: CanvasImageSource, w: number, h: number): GrabbedPayload {
    const k = Math.min(h, 1440);
    const z = k / h;
    const W = Math.round(w * z);
    const L = Math.round(0.5 * k);
    const M = Math.round(1.32 * k);
    const R = Math.round(0.42 * k);
    const wide = W > L + M + R;
    const cw = wide ? L + M + R : W;

    this.cv.width = cw;
    this.cv.height = k;
    if (wide) {
      this.cx.drawImage(src, 0, 0, L / z, h, 0, 0, L, k);
      this.cx.drawImage(src, w / 2 - M / z / 2, 0, M / z, h, L, 0, M, k);
      this.cx.drawImage(src, w - R / z, 0, R / z, h, L + M, 0, R, k);
    } else {
      this.cx.drawImage(src, 0, 0, W, k);
    }
    const imageData = this.cx.getImageData(0, 0, cw, k);
    const frame: VisionFrame = {
      k,
      c: wide ? L + M / 2 : W / 2,
      l: 0,
      r: cw,
      y: 0,
      full: true,
    };
    const snapshot: CapturedFrame = {
      width: cw,
      height: k,
      data: imageData.data,
      screen: true,
      frame,
      timestamp: Date.now(),
    };
    this.lastFrame = snapshot;
    const transferCopy = new Uint8ClampedArray(imageData.data);
    return {
      img: { w: cw, h: k, d: transferCopy },
      frame,
      snapshot,
    };
  }

  /**
   * Capture an arbitrary cropped screenshot without ultrawide stitching.
   */
  public grabPlain(src: CanvasImageSource, w: number, h: number): GrabbedPayload {
    this.cv.width = w;
    this.cv.height = h;
    this.cx.drawImage(src, 0, 0);
    const imageData = this.cx.getImageData(0, 0, w, h);
    const snapshot: CapturedFrame = {
      width: w,
      height: h,
      data: imageData.data,
      screen: false,
      frame: null,
      timestamp: Date.now(),
    };
    this.lastFrame = snapshot;
    const transferCopy = new Uint8ClampedArray(imageData.data);
    return {
      img: { w, h, d: transferCopy },
      frame: null,
      snapshot,
    };
  }

  /**
   * Create a fresh transferable PixelImage from the stored snapshot (for calibration re-read).
   */
  public cloneLastForWorker(): { img: PixelImage; screen: boolean; frame: VisionFrame | null } | null {
    if (!this.lastFrame) return null;
    return {
      img: {
        w: this.lastFrame.width,
        h: this.lastFrame.height,
        d: new Uint8ClampedArray(this.lastFrame.data),
      },
      screen: this.lastFrame.screen,
      frame: this.lastFrame.frame ? Object.assign({}, this.lastFrame.frame) : null,
    };
  }

  public grabVideo(): GrabbedPayload | null {
    if (!this.video || !this.video.videoWidth || !this.video.videoHeight) return null;
    try {
      return this.grab(this.video, this.video.videoWidth, this.video.videoHeight);
    } catch {
      return null;
    }
  }

  public async startDisplay(onEnded: () => void): Promise<void> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('UNSUPPORTED');
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      audio: false,
      video: {
        width: { ideal: 7680 },
        height: { ideal: 4320 },
        frameRate: { ideal: 5, max: 10 },
      },
    });
    this.stream = stream;
    const video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    this.video = video;
    const track = stream.getVideoTracks()[0];
    if (track) track.addEventListener('ended', onEnded);
  }

  public stopDisplay(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
    }
    this.stream = null;
    this.video = null;
  }

  public exportFramePng(frame: CapturedFrame | null = this.lastFrame, maxWidth = 1280): string | null {
    if (!frame) return null;
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = frame.width;
    srcCanvas.height = frame.height;
    const sctx = srcCanvas.getContext('2d');
    if (!sctx) return null;
    const imgData = new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height);
    sctx.putImageData(imgData, 0, 0);

    if (frame.width <= maxWidth) {
      return srcCanvas.toDataURL('image/png');
    }
    const scale = maxWidth / frame.width;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = Math.round(frame.width * scale);
    outCanvas.height = Math.round(frame.height * scale);
    const octx = outCanvas.getContext('2d');
    if (!octx) return srcCanvas.toDataURL('image/png');
    octx.drawImage(srcCanvas, 0, 0, outCanvas.width, outCanvas.height);
    return outCanvas.toDataURL('image/png');
  }
}
