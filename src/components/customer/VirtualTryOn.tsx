import { useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Move, ShieldCheck, X, ZoomIn, ZoomOut, RotateCcw } from "lucide-react";
import { FilesetResolver, PoseLandmarker, type PoseLandmarkerResult } from "@mediapipe/tasks-vision";
import {
  computeLowerBodyFit,
  computeUpperBodyFit,
  drawGarmentRect,
  drawGarmentWarp,
  getGarmentProfile,
  getSilhouetteWidthAtY,
  imageTilt,
  type BodyFrame,
} from "./tryOnFit";

interface TryOnProps {
  garmentUrl: string;
  productName: string;
  /** Pass the product's actual category (e.g. "Tops", "Skirts", "Pants", "Dresses"). */
  category?: string;
  onClose: () => void;
}

/** Landmark visibility needed to START showing the overlay, and to KEEP showing it once locked on. */
const START_VISIBILITY = 0.4;
const KEEP_VISIBILITY = 0.2;
/** Arms must be clearly visible before they change the garment or are drawn over it. */
const ARM_VISIBILITY = 0.55;
/** Consecutive frame errors tolerated before the camera is stopped. */
const MAX_CONSECUTIVE_FRAME_ERRORS = 5;
/**
 * Frames a locked-on pose may fail the visibility/plausibility checks before
 * the overlay is hidden. Bridges brief detection dropouts (a hand passing in
 * front, motion blur, a dim room) without flicker; ~0.5 s at 30 fps.
 */
const LOST_POSE_GRACE_FRAMES = 15;
/** Ignore shoulder/hip lean smaller than this (radians) so a straight stance draws straight. */
const TILT_DEADBAND = 0.04;

const setOfSecureCameraErrors: Record<string, string> = {
  NotAllowedError: "Camera permission was denied. Allow camera access in your browser settings and try again.",
  NotFoundError: "No usable webcam was found. Connect or enable a camera and allow camera access for this browser.",
  NotReadableError: "The camera is already in use by another application. Close the Camera app or any video-call app, then try again.",
  OverconstrainedError: "The webcam rejected both camera requests. Check Windows camera privacy settings and close any app using the camera.",
  SecurityError: "Camera access is blocked by browser security. Open DIANE using HTTPS or localhost.",
};

/**
 * Prefer the user-facing camera on phones, but don't require it or a portrait
 * resolution. Many laptop webcams do not expose a facingMode or 720x1280 mode.
 * If the preferred request is rejected, retry with the browser's default webcam.
 */
async function getCompatibleCameraStream(onFallback: () => void): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "user" } },
      audio: false,
    });
  } catch (preferredError) {
    const errorName =
      preferredError instanceof Error && "name" in preferredError
        ? String(preferredError.name)
        : "";
    const canRetryWithDefaultCamera = [
      "OverconstrainedError",
      "ConstraintNotSatisfiedError",
      "NotFoundError",
    ].includes(errorName);

    if (!canRetryWithDefaultCamera) throw preferredError;

    onFallback();
    return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  }
}

export function VirtualTryOn({ garmentUrl, productName, category = "", onClose }: TryOnProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const frameRef = useRef<number | null>(null);
  const garmentRef = useRef<HTMLImageElement | null>(null);
  const garmentErrorRef = useRef<string | null>(null);
  // The frame loop and the visibility handler are created once, so they read
  // the latest props through this ref instead of a stale first-render closure.
  const propsRef = useRef({ category, productName });
  propsRef.current = { category, productName };
  // Smooth small frame-to-frame landmark changes so garments do not jitter.
  const smoothedLandmarksRef = useRef<Array<{ x: number; y: number; visibility?: number }> | null>(null);
  const lastPoseAtRef = useRef(0);
  // True while the overlay is locked onto a reliable pose (visibility hysteresis).
  const poseLockedRef = useRef(false);
  const lostFramesRef = useRef(0);
  const errorCountRef = useRef(0);
  const segmentationCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const personLayerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const armMaskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const segmentationUpdatedAtRef = useRef(0);
  const smoothedFitRef = useRef<Record<string, number>>({});
  const startInProgressRef = useRef(false);
  const isMountedRef = useRef(false);
  const statusRef = useRef("Camera is off. Start when you are ready.");
  const [running, setRunning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [status, setStatus] = useState(statusRef.current);
  const [garmentError, setGarmentError] = useState<string | null>(null);
  const [cameraZoom, setCameraZoom] = useState(1);
  const [hardwareZoomRange, setHardwareZoomRange] = useState<{ min: number; max: number } | null>(null);
  const [hardwareZoomActive, setHardwareZoomActive] = useState(false);

  const updateStatus = (message: string) => {
    if (statusRef.current !== message) {
      statusRef.current = message;
      setStatus(message);
    }
  };

  const smoothFitMeasurement = (key: string, value: number, amount = 0.24) => {
    const previous = smoothedFitRef.current[key];
    const smoothed = previous === undefined ? value : previous + (value - previous) * amount;
    smoothedFitRef.current[key] = smoothed;
    return smoothed;
  };

  /** Forget old pose/fit history so the overlay does not jump from stale data after a pause. */
  const resetTrackingState = () => {
    smoothedLandmarksRef.current = null;
    smoothedFitRef.current = {};
    lastPoseAtRef.current = 0;
    poseLockedRef.current = false;
    lostFramesRef.current = 0;
    segmentationUpdatedAtRef.current = 0;
    errorCountRef.current = 0;
  };

  const stopCamera = (updateUi = true) => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
    resetTrackingState();
    [segmentationCanvasRef, personLayerCanvasRef, armMaskCanvasRef].forEach((canvasRef) => {
      const offscreen = canvasRef.current;
      if (offscreen) {
        const offscreenContext = offscreen.getContext("2d");
        offscreenContext?.clearRect(0, 0, offscreen.width, offscreen.height);
      }
    });
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (context && canvas) context.clearRect(0, 0, canvas.width, canvas.height);
    startInProgressRef.current = false;
    if (updateUi && isMountedRef.current) {
      setRunning(false);
      setStarting(false);
      updateStatus("Camera is off.");
    }
  };

  /** The browser or OS ended the camera (unplugged, taken by another app, permission revoked). */
  const handleTrackEnded = () => {
    if (!isMountedRef.current || !streamRef.current) return;
    stopCamera();
    updateStatus("The camera was disconnected or taken by another app. Press Start Camera to try again.");
  };

  useEffect(() => {
    let cancelled = false;
    let retriedWithoutCors = false;
    garmentRef.current = null;
    garmentErrorRef.current = null;
    setGarmentError(null);

    const failGarment = (message: string) => {
      garmentRef.current = null;
      garmentErrorRef.current = message;
      setGarmentError(message);
    };

    if (!garmentUrl) {
      failGarment("This product has no try-on image. Live try-on is unavailable for it.");
      return undefined;
    }

    const garment = new Image();
    // Supabase Storage images are cross-origin; anonymous CORS lets the canvas
    // inspect PNG transparency so empty margins can be excluded during fitting.
    garment.crossOrigin = "anonymous";
    garment.decoding = "async";
    garment.onload = () => {
      if (cancelled) return;
      if (garment.naturalWidth > 0 && garment.naturalHeight > 0) {
        // Measure the garment once now, not inside the first camera frame.
        getGarmentProfile(garment);
        garmentRef.current = garment;
        garmentErrorRef.current = null;
        setGarmentError(null);
      } else {
        failGarment("The try-on image for this product is empty or invalid.");
      }
    };
    garment.onerror = () => {
      if (cancelled) return;
      if (!retriedWithoutCors) {
        // Retry once without CORS. The garment still draws; only transparency
        // trimming is skipped if the browser blocks pixel inspection.
        retriedWithoutCors = true;
        garment.removeAttribute("crossorigin");
        garment.src = garmentUrl;
        return;
      }
      failGarment("The try-on image for this product could not be loaded. Check the product's try-on image URL.");
    };
    garment.src = garmentUrl;

    return () => {
      cancelled = true;
      garment.onload = null;
      garment.onerror = null;
    };
  }, [garmentUrl]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      // Release camera and MediaPipe resources, including late setup completions.
      isMountedRef.current = false;
      stopCamera(false);
      garmentRef.current = null;
    };
    // Camera resources are owned by this modal instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyCameraZoom = async (nextZoom: number) => {
    const track = streamRef.current?.getVideoTracks()[0];
    let minimumZoom = 1;
    let hardwareCapabilities: (MediaTrackCapabilities & { zoom?: { min: number; max: number; step?: number } }) | null = null;

    if (track) {
      try {
        hardwareCapabilities = track.getCapabilities() as MediaTrackCapabilities & {
          zoom?: { min: number; max: number; step?: number };
        };
        if (hardwareCapabilities.zoom) {
          minimumZoom = Math.max(0.5, hardwareCapabilities.zoom.min);
          setHardwareZoomRange({
            min: hardwareCapabilities.zoom.min,
            max: hardwareCapabilities.zoom.max,
          });
        } else {
          setHardwareZoomRange(null);
        }
      } catch {
        hardwareCapabilities = null;
        setHardwareZoomRange(null);
      }
    } else if (hardwareZoomRange) {
      minimumZoom = Math.max(0.5, hardwareZoomRange.min);
    }

    // A browser-only fallback cannot create a wider field of view. Never
    // scale the entire video element below 1x, because that makes the camera
    // image shrink into a small rectangle. Sub-1x is allowed only when the
    // actual device camera exposes a hardware zoom range that supports it.
    const bounded = Math.min(1.5, Math.max(minimumZoom, Number(nextZoom.toFixed(1))));
    setCameraZoom(bounded);

    if (!track) {
      setHardwareZoomActive(false);
      return;
    }

    try {
      const zoom = hardwareCapabilities?.zoom;
      if (zoom && bounded >= zoom.min && bounded <= zoom.max) {
        await track.applyConstraints({
          advanced: [{ zoom: bounded } as MediaTrackConstraintSet],
        });
        setHardwareZoomActive(true);
      } else {
        if (zoom) {
          const neutralZoom = Math.min(zoom.max, Math.max(zoom.min, 1));
          await track.applyConstraints({
            advanced: [{ zoom: neutralZoom } as MediaTrackConstraintSet],
          });
        }
        setHardwareZoomActive(false);
      }
    } catch {
      // Visual zoom-in remains available when hardware zoom is unsupported.
      setHardwareZoomActive(false);
    }
  };

  const renderFrame = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const landmarker = landmarkerRef.current;
    const stream = streamRef.current;
    if (!video || !canvas || !landmarker || !stream || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      frameRef.current = requestAnimationFrame(renderFrame);
      return;
    }

    if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
    if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      updateStatus("The try-on canvas is unavailable in this browser.");
      stopCamera();
      return;
    }

    context.clearRect(0, 0, canvas.width, canvas.height);
    let result: PoseLandmarkerResult | null = null;
    try {
      const frameTime = performance.now();
      result = landmarker.detectForVideo(video, frameTime);

      // Update the person segmentation mask at a moderate rate to reduce the
      // GPU-to-CPU transfer cost, while reusing the latest mask between updates.
      const segmentationMask = result.segmentationMasks?.[0];
      if (segmentationMask && frameTime - segmentationUpdatedAtRef.current >= 100) {
        const maskCanvas = segmentationCanvasRef.current ?? document.createElement("canvas");
        segmentationCanvasRef.current = maskCanvas;
        if (maskCanvas.width !== segmentationMask.width) maskCanvas.width = segmentationMask.width;
        if (maskCanvas.height !== segmentationMask.height) maskCanvas.height = segmentationMask.height;
        const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true });
        if (maskContext) {
          const maskValues = segmentationMask.getAsFloat32Array();
          const maskImage = maskContext.createImageData(maskCanvas.width, maskCanvas.height);
          for (let index = 0; index < maskValues.length; index += 1) {
            const pixelIndex = index * 4;
            maskImage.data[pixelIndex] = 255;
            maskImage.data[pixelIndex + 1] = 255;
            maskImage.data[pixelIndex + 2] = 255;
            maskImage.data[pixelIndex + 3] = Math.round(Math.max(0, Math.min(1, maskValues[index])) * 255);
          }
          maskContext.putImageData(maskImage, 0, 0);
          segmentationUpdatedAtRef.current = frameTime;
        }
      } else if (!segmentationMask && segmentationCanvasRef.current) {
        // Never reuse a stale person mask if this frame did not produce one.
        const staleMaskContext = segmentationCanvasRef.current.getContext("2d");
        staleMaskContext?.clearRect(
          0,
          0,
          segmentationCanvasRef.current.width,
          segmentationCanvasRef.current.height,
        );
        segmentationUpdatedAtRef.current = 0;
      }

      const detectedPose = result.landmarks[0];
      const previousPose = smoothedLandmarksRef.current;
      if (detectedPose) lastPoseAtRef.current = frameTime;
      const pose = detectedPose?.map((point, index) => {
        const previous = previousPose?.[index];
        const movement = previous ? Math.hypot(point.x - previous.x, point.y - previous.y) : 1;
        // Small movements are treated as sensor noise and heavily damped
        // (steady when standing still, even in a dim room); real movement
        // follows quickly to limit lag. Low-confidence points are trusted less.
        const baseSmoothing = movement < 0.006
          ? 0.06
          : Math.min(0.5, 0.1 + movement * 5);
        const smoothing = (point.visibility ?? 1) < 0.5 ? baseSmoothing * 0.5 : baseSmoothing;
        return {
          ...point,
          x: previous ? previous.x + (point.x - previous.x) * smoothing : point.x,
          y: previous ? previous.y + (point.y - previous.y) * smoothing : point.y,
        };
      }) ?? (previousPose && frameTime - lastPoseAtRef.current < 600 ? previousPose : undefined);
      smoothedLandmarksRef.current = pose
        ? pose.map(({ x, y, visibility }) => ({ x, y, visibility }))
        : null;
      const garment = garmentRef.current;
      if (!garment || garment.naturalWidth === 0) {
        updateStatus(garmentErrorRef.current ?? "Loading the selected garment overlay…");
      } else if (!pose) {
        poseLockedRef.current = false;
        smoothedFitRef.current = {};
        updateStatus("Step back until your shoulders and hips are visible.");
      } else {
        // MediaPipe pose landmark indexes: shoulders 11/12, hips 23/24,
        // knees 25/26, ankles 27/28. Tops and bottoms use different anchors.
        const leftShoulder = pose[11];
        const rightShoulder = pose[12];
        let leftHip = pose[23];
        let rightHip = pose[24];
        const leftKnee = pose[25];
        const rightKnee = pose[26];
        const leftAnkle = pose[27];
        const rightAnkle = pose[28];

        const visibilityThreshold = poseLockedRef.current ? KEEP_VISIBILITY : START_VISIBILITY;
        const pointVisible = (point: (typeof pose)[number] | undefined, threshold = KEEP_VISIBILITY) =>
          Boolean(point && (point.visibility ?? 1) >= threshold);
        const midpointX = (a: (typeof pose)[number], b: (typeof pose)[number]) =>
          ((a.x + b.x) / 2) * canvas.width;
        const midpointY = (a: (typeof pose)[number], b: (typeof pose)[number]) =>
          ((a.y + b.y) / 2) * canvas.height;
        const distance = (a: (typeof pose)[number], b: (typeof pose)[number]) =>
          Math.hypot((a.x - b.x) * canvas.width, (a.y - b.y) * canvas.height);

        const { category: liveCategory, productName: liveProductName } = propsRef.current;
        const normalizedCategory = `${liveCategory} ${liveProductName}`.toLowerCase();
        const isDress = /\b(dress|dresses|gown|gowns|jumpsuit|romper)\b/.test(normalizedCategory);
        const isOuterwear = /\b(outerwear|coat|coats|jacket|jackets|blazer|blazers|cardigan|cardigans|parka|parkas)\b/.test(normalizedCategory);
        const isSkirt = /\b(skirt|skirts)\b/.test(normalizedCategory);
        const isShorts = /\b(shorts|short)\b/.test(normalizedCategory);
        const isPants = /\b(pants|trousers|jeans|leggings|joggers)\b/.test(normalizedCategory);
        const isGenericBottom = /\b(bottom|bottoms)\b/.test(normalizedCategory);
        // A dress named "... skirt dress" is still a dress.
        const isBottom = !isDress && (isSkirt || isShorts || isPants || isGenericBottom);
        // Tops and outerwear only need the shoulders: when the hips are hidden
        // (sitting at a desk, dim light) estimate them from shoulder width.
        // Bottoms and dresses still need real hip landmarks.
        const needsHips = isBottom || isDress;
        const shouldersVisible = [leftShoulder, rightShoulder]
          .every((point) => pointVisible(point, visibilityThreshold));
        const hipsVisible = [leftHip, rightHip]
          .every((point) => pointVisible(point, visibilityThreshold));
        if (!needsHips && shouldersVisible && !hipsVisible) {
          const span = Math.hypot(leftShoulder.x - rightShoulder.x, (leftShoulder.y - rightShoulder.y) * (canvas.height / canvas.width));
          const midX = (leftShoulder.x + rightShoulder.x) / 2;
          const midY = (leftShoulder.y + rightShoulder.y) / 2;
          const torsoDown = (span * 1.45 * canvas.width) / canvas.height;
          const sideX = (leftShoulder.x - rightShoulder.x) * 0.31;
          leftHip = { ...leftShoulder, x: midX + sideX, y: midY + torsoDown, visibility: 1 };
          rightHip = { ...rightShoulder, x: midX - sideX, y: midY + torsoDown, visibility: 1 };
        }
        const requiredVisible = shouldersVisible && (hipsVisible || !needsHips);
        // Reject geometry that cannot be a front-facing torso (sideways body,
        // landmarks swapped or collapsed) instead of drawing a distorted garment.
        const rawShoulderSpan = distance(leftShoulder, rightShoulder);
        const rawTorso = midpointY(leftHip, rightHip) - midpointY(leftShoulder, rightShoulder);
        const plausibleTorso =
          rawShoulderSpan > canvas.width * 0.06 &&
          rawTorso > rawShoulderSpan * 0.55 &&
          rawTorso < rawShoulderSpan * 3.6;
        const geometryOk = requiredVisible && plausibleTorso;
        // Hysteresis plus a short grace period: once locked on, a few bad
        // frames keep the last smoothed placement instead of flickering off.
        if (geometryOk) lostFramesRef.current = 0;
        else lostFramesRef.current += 1;
        const visible = geometryOk ||
          (poseLockedRef.current && lostFramesRef.current <= LOST_POSE_GRACE_FRAMES && smoothedFitRef.current.torsoLength !== undefined);
        poseLockedRef.current = visible;

        if (!visible) {
          smoothedFitRef.current = {};
          updateStatus(requiredVisible
            ? "Face the camera so your shoulders are square to the screen."
            : needsHips
              ? "Step back until your shoulders and hips are visible."
              : "Step back until both shoulders are visible.");
        } else {

          const leftElbow = pose[13];
          const rightElbow = pose[14];
          const leftWrist = pose[15];
          const rightWrist = pose[16];
          const rawShoulderY = midpointY(leftShoulder, rightShoulder);
          // Raising the arms lifts and widens the shoulder landmarks. Follow
          // position changes, but hold the garment's size and shape steady
          // instead of stretching it after the arms.
          const armsRaised = [leftElbow, rightElbow, leftWrist, rightWrist].some(
            (point) => pointVisible(point, ARM_VISIBILITY) && point!.y * canvas.height < rawShoulderY,
          );
          const sizeRate = armsRaised ? 0.03 : 0.12;
          // During the grace period after a bad frame, hold the last placement.
          const fitMeasure = (key: string, value: number, amount: number) =>
            smoothFitMeasurement(key, value, geometryOk ? amount : 0);

          const shoulderCenterX = fitMeasure("shoulderX", midpointX(leftShoulder, rightShoulder), 0.3);
          const shoulderY = fitMeasure("shoulderY", rawShoulderY, armsRaised ? 0.1 : 0.3);
          const hipCenterX = fitMeasure("hipX", midpointX(leftHip, rightHip), 0.3);
          const hipY = fitMeasure("hipY", midpointY(leftHip, rightHip), 0.3);
          const torsoLength = fitMeasure("torsoLength", Math.max(1, hipY - shoulderY), sizeRate);
          const jointSpan = fitMeasure("jointSpan", distance(leftShoulder, rightShoulder), sizeRate);
          const shoulderWidth = jointSpan * 1.22;
          const landmarkHipWidth = fitMeasure("hipLandmarks", distance(leftHip, rightHip) * 1.3, sizeRate);
          const deadband = (tilt: number) =>
            Math.abs(tilt) < TILT_DEADBAND ? 0 : tilt - Math.sign(tilt) * TILT_DEADBAND;
          const shoulderTilt = fitMeasure("shoulderTilt", deadband(imageTilt(
            leftShoulder.x * canvas.width, leftShoulder.y * canvas.height,
            rightShoulder.x * canvas.width, rightShoulder.y * canvas.height,
          )), 0.15);
          const hipTilt = fitMeasure("hipTilt", deadband(imageTilt(
            leftHip.x * canvas.width, leftHip.y * canvas.height,
            rightHip.x * canvas.width, rightHip.y * canvas.height,
          )), 0.15);
          const torsoCenterX = shoulderCenterX * 0.65 + hipCenterX * 0.35;
          const waistY = shoulderY + torsoLength * 0.62;
          const segmentationForFit = segmentationCanvasRef.current;
          // The size-chart reference guides relative waist/hip fitting.
          // Webcam pixels cannot identify exact centimeters or a reliable S-XXXL
          // label without a known-distance calibration, so use silhouette ratios.
          const waistSilhouette = getSilhouetteWidthAtY(
            segmentationForFit, waistY / canvas.height, torsoCenterX / canvas.width,
          );
          const hipSilhouette = getSilhouetteWidthAtY(
            segmentationForFit, hipY / canvas.height, hipCenterX / canvas.width,
          );
          const clampWidth = (value: number, minimum: number, maximum: number) =>
            Math.max(minimum, Math.min(maximum, value));
          // Arms resting against the sides (or a hand on the waist) merge into
          // the torso silhouette, so keep each width inside a band around the
          // shoulder/hip landmarks.
          const waistWidth = fitMeasure("waistWidth", clampWidth(
            waistSilhouette ? waistSilhouette * canvas.width : landmarkHipWidth * 0.82,
            shoulderWidth * 0.58,
            shoulderWidth * 0.74,
          ), sizeRate * 0.6);
          const hipWidth = fitMeasure("hipWidth", clampWidth(
            hipSilhouette ? hipSilhouette * canvas.width : landmarkHipWidth,
            landmarkHipWidth * 0.9,
            Math.min(landmarkHipWidth * 1.35, shoulderWidth * 1.25),
          ), sizeRate * 0.6);
          const kneesVisible = pointVisible(leftKnee) && pointVisible(rightKnee);
          const anklesVisible = pointVisible(leftAnkle) && pointVisible(rightAnkle);
          const ankleY = anklesVisible ? midpointY(leftAnkle, rightAnkle) : null;

          const body: BodyFrame = {
            shoulderCenterX,
            shoulderY,
            hipCenterX,
            hipY,
            jointSpan,
            torsoLength,
            waistWidth,
            hipWidth,
            shoulderTilt,
            hipTilt,
          };
          const profile = getGarmentProfile(garment);

          // Horizontal band the garment covers, used for arm compositing below.
          let garmentLeft: number;
          let garmentRight: number;
          let garmentTop: number;
          let garmentBottom: number;

          context.save();
          context.globalAlpha = 1;

          if (isBottom) {
            const kind = isPants ? "pants" : isShorts ? "shorts" : "skirt";
            const fit = computeLowerBodyFit(kind, profile, body, ankleY);
            drawGarmentRect(context, profile, fit);
            garmentLeft = fit.centerX - fit.width / 2;
            garmentRight = fit.centerX + fit.width / 2;
            garmentTop = fit.topY;
            garmentBottom = fit.topY + fit.height;
            updateStatus(isPants
              ? anklesVisible ? "Tracking your waist and legs." : "Tracking your waist. Step back to show your ankles for full-length fit."
              : isShorts
                ? "Tracking your waist and upper legs."
                : kneesVisible ? "Tracking your waist and hips." : "Tracking your waist and hips. Step back to see the full skirt length.");
          } else {
            const kind = isDress ? "dress" : isOuterwear ? "outerwear" : "top";
            const fit = computeUpperBodyFit(kind, profile, body);
            drawGarmentWarp(context, profile, fit);
            // Arms in front of the body are only those over the garment's torso.
            garmentLeft = shoulderCenterX - jointSpan * 0.42;
            garmentRight = shoulderCenterX + jointSpan * 0.42;
            garmentTop = fit.topY;
            garmentBottom = fit.topY + fit.height;
            updateStatus(armsRaised
              ? "Arms raised: keeping the garment shape steady."
              : isDress
                ? "Tracking your shoulders, waist, and lower body."
                : isOuterwear
                  ? "Tracking your shoulders, chest, and waist."
                  : "Tracking your shoulders and upper body.");
          }

          // Draw the user's real forearms and hands back over the garment, but
          // only where they are in front of it (e.g. a hand across the waist).
          // Upper arms and arms hanging at the sides are left under the
          // garment so its sleeves are not cut away. The segmentation mask
          // removes the background so only the person is composited.
          const segmentationCanvas = segmentationCanvasRef.current;
          type PosePoint = NonNullable<(typeof pose)[number]>;
          const forearmInFront = (elbow: PosePoint | undefined, wrist: PosePoint | undefined) => {
            if (!pointVisible(elbow, ARM_VISIBILITY) || !pointVisible(wrist, ARM_VISIBILITY)) return false;
            const wx = wrist!.x * canvas.width;
            const wy = wrist!.y * canvas.height;
            return wx > garmentLeft && wx < garmentRight && wy > garmentTop && wy < garmentBottom;
          };
          const forearms: Array<[PosePoint, PosePoint]> = [];
          if (forearmInFront(leftElbow, leftWrist)) forearms.push([leftElbow!, leftWrist!]);
          if (forearmInFront(rightElbow, rightWrist)) forearms.push([rightElbow!, rightWrist!]);

          if (segmentationCanvas && forearms.length > 0) {
            const armMaskCanvas = armMaskCanvasRef.current ?? document.createElement("canvas");
            const personLayerCanvas = personLayerCanvasRef.current ?? document.createElement("canvas");
            armMaskCanvasRef.current = armMaskCanvas;
            personLayerCanvasRef.current = personLayerCanvas;

            [armMaskCanvas, personLayerCanvas].forEach((offscreen) => {
              if (offscreen.width !== canvas.width) offscreen.width = canvas.width;
              if (offscreen.height !== canvas.height) offscreen.height = canvas.height;
            });

            const armMaskContext = armMaskCanvas.getContext("2d");
            const personLayerContext = personLayerCanvas.getContext("2d");

            if (armMaskContext && personLayerContext) {
              armMaskContext.clearRect(0, 0, canvas.width, canvas.height);
              armMaskContext.strokeStyle = "rgba(255, 255, 255, 1)";
              armMaskContext.lineCap = "round";
              armMaskContext.lineJoin = "round";
              armMaskContext.lineWidth = Math.max(18, jointSpan * 0.3);
              forearms.forEach(([elbow, wrist]) => {
                // Extend past the wrist so the hand is included.
                const handX = wrist.x + (wrist.x - elbow.x) * 0.45;
                const handY = wrist.y + (wrist.y - elbow.y) * 0.45;
                armMaskContext.beginPath();
                armMaskContext.moveTo(elbow.x * canvas.width, elbow.y * canvas.height);
                armMaskContext.lineTo(handX * canvas.width, handY * canvas.height);
                armMaskContext.stroke();
              });

              personLayerContext.clearRect(0, 0, canvas.width, canvas.height);
              personLayerContext.globalCompositeOperation = "source-over";
              personLayerContext.drawImage(video, 0, 0, canvas.width, canvas.height);
              // Intersect the person segmentation with the forearm corridor.
              personLayerContext.globalCompositeOperation = "destination-in";
              personLayerContext.drawImage(segmentationCanvas, 0, 0, canvas.width, canvas.height);
              personLayerContext.drawImage(armMaskCanvas, 0, 0);
              personLayerContext.globalCompositeOperation = "source-over";

              context.drawImage(personLayerCanvas, 0, 0, canvas.width, canvas.height);
            }
          }

          context.restore();
        }
      }
      errorCountRef.current = 0;
    } catch {
      // A single bad frame should not end the session. Stop only if frames keep failing.
      errorCountRef.current += 1;
      if (errorCountRef.current >= MAX_CONSECUTIVE_FRAME_ERRORS) {
        updateStatus("Pose tracking stopped unexpectedly. Stop the camera and try again.");
        stopCamera();
        return;
      }
    } finally {
      // Always release the native result, including on a failed frame.
      result?.close();
    }
    frameRef.current = requestAnimationFrame(renderFrame);
  };

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
        // Keep the active stream and pose model alive while the shopper checks
        // another tab. Resume the same pipeline when this page becomes visible.
        return;
      }

      const stream = streamRef.current;
      if (!stream || !landmarkerRef.current || frameRef.current !== null) return;

      // The browser may have ended the camera while the tab was in the background.
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState === "ended") {
        stopCamera();
        updateStatus("The camera stopped while this tab was hidden. Press Start Camera to resume.");
        return;
      }

      // Drop pre-hide pose history so the garment does not jump from stale data.
      resetTrackingState();
      const resume = () => {
        if (frameRef.current === null && streamRef.current && landmarkerRef.current) {
          frameRef.current = requestAnimationFrame(renderFrame);
        }
      };
      const video = videoRef.current;
      if (video?.paused) {
        video.play().then(resume).catch(() => {
          stopCamera();
          updateStatus("The camera paused while this tab was hidden. Press Start Camera to resume.");
        });
      } else {
        resume();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
    // The stream, landmarker, and frame loop are refs owned by this modal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startCamera = async () => {
    if (running || startInProgressRef.current) return;
    if (!window.isSecureContext) {
      updateStatus("Camera is blocked on this HTTP or Messenger preview page. On your phone, open the published HTTPS link in Chrome or Safari. An address like 192.168.x.x cannot use the camera; localhost works only on the same computer.");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      updateStatus("This browser does not provide camera access. Use an up-to-date Chrome, Edge, or Safari browser over HTTPS.");
      return;
    }

    startInProgressRef.current = true;
    setStarting(true);
    updateStatus("Requesting camera permission…");

    // Never hold two webcam streams: release any leftover stream first.
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    resetTrackingState();

    try {
      if ("permissions" in navigator) {
        const permission = await navigator.permissions
          .query({ name: "camera" as PermissionName })
          .catch(() => null);
        if (permission?.state === "denied") {
          throw new DOMException("Camera permission is blocked.", "NotAllowedError");
        }
      }

      const stream = await getCompatibleCameraStream(() =>
        updateStatus("This laptop does not support the preferred front-camera settings. Trying its default webcam…"),
      );
      if (!isMountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        startInProgressRef.current = false;
        return;
      }
      streamRef.current = stream;
      setCameraZoom(1);
      setHardwareZoomActive(false);
      const videoTrack = stream.getVideoTracks()[0];
      videoTrack?.addEventListener("ended", handleTrackEnded);
      try {
        const capabilities = videoTrack?.getCapabilities() as (MediaTrackCapabilities & { zoom?: { min: number; max: number; step?: number } }) | undefined;
        setHardwareZoomRange(capabilities?.zoom ? { min: capabilities.zoom.min, max: capabilities.zoom.max } : null);
      } catch {
        setHardwareZoomRange(null);
      }
      const video = videoRef.current;
      if (!video) throw new Error("The camera preview element is not ready.");
      video.srcObject = stream;
      await new Promise<void>((resolve, reject) => {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          resolve();
          return;
        }
        const timeout = window.setTimeout(() => reject(new Error("Camera preview timed out.")), 12000);
        video.addEventListener(
          "loadeddata",
          () => {
            window.clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
        video.addEventListener(
          "error",
          () => {
            window.clearTimeout(timeout);
            reject(new Error("The browser could not start the camera preview."));
          },
          { once: true },
        );
      });
      await video.play();
      if (!isMountedRef.current) {
        stopCamera(false);
        return;
      }

      updateStatus("Preparing on-device body tracking…");
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm",
      );
      if (!isMountedRef.current) {
        stopCamera(false);
        return;
      }

      // The "full" pose model gives steadier landmarks than "lite" (less
      // shaking, especially in dim light). Fall back to lite if it cannot run.
      const modelPath = (variant: "full" | "lite") =>
        `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${variant}/float16/latest/pose_landmarker_${variant}.task`;
      const createLandmarker = (variant: "full" | "lite", delegate: "GPU" | "CPU", outputSegmentationMasks: boolean) =>
        PoseLandmarker.createFromOptions(vision, {
          runningMode: "VIDEO" as const,
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
          outputSegmentationMasks,
          baseOptions: { modelAssetPath: modelPath(variant), delegate },
        });

      const attempts: Array<["full" | "lite", "GPU" | "CPU", boolean]> = [
        ["full", "GPU", true],
        ["lite", "GPU", true],
        ["lite", "CPU", true],
        // Keep a pose-only camera working where segmentation masks are unavailable.
        ["lite", "GPU", false],
        ["lite", "CPU", false],
      ];
      let landmarker: PoseLandmarker | null = null;
      let lastLandmarkerError: unknown = null;
      for (const [variant, delegate, masks] of attempts) {
        if (!isMountedRef.current) {
          stopCamera(false);
          return;
        }
        try {
          landmarker = await createLandmarker(variant, delegate, masks);
          break;
        } catch (attemptError) {
          lastLandmarkerError = attemptError;
        }
      }
      if (!landmarker) throw lastLandmarkerError ?? new Error("Body tracking could not start on this device.");

      if (!isMountedRef.current) {
        landmarker.close();
        stopCamera(false);
        return;
      }
      landmarkerRef.current = landmarker;

      setRunning(true);
      setStarting(false);
      startInProgressRef.current = false;
      updateStatus("Camera ready. Stand back so your shoulders and hips are visible.");
      frameRef.current = requestAnimationFrame(renderFrame);
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      const message = name && setOfSecureCameraErrors[name]
        ? setOfSecureCameraErrors[name]
        : error instanceof Error
          ? error.message
          : "The camera or pose tracker is unavailable on this device.";
      stopCamera(isMountedRef.current);
      if (isMountedRef.current) updateStatus(message);
    }
  };

  // Show a garment-image problem even before the camera is started.
  const shownStatus = !running && garmentError ? garmentError : status;
  const zoomModeLabel = `${hardwareZoomActive
    ? "Device camera zoom"
    : cameraZoom > 1
      ? "Fit-to-frame zoom"
      : "Standard camera view"}${hardwareZoomRange ? " · hardware supported" : " · hardware zoom unavailable"}`;

  return (
    <div className="tryon-backdrop" role="dialog" aria-modal="true" aria-label={`Virtual try-on for ${productName}`}>
      <div className="tryon-panel">
        <header className="tryon-header">
          <div className="tryon-header__product">
            <img src={garmentUrl} alt="" />
            <div>
              <span className="eyebrow">LIVE FIT STUDIO</span>
              <h2>{productName}</h2>
            </div>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Close try-on">
            <X />
          </button>
        </header>
        <div className={`camera-stage ${running ? "camera-stage--running" : ""}`}>
          <video
            ref={videoRef}
            muted
            playsInline
            autoPlay
            style={{ transform: `scaleX(-1) scale(${hardwareZoomActive || cameraZoom <= 1 ? 1 : cameraZoom})` }}
          />
          <canvas
            ref={canvasRef}
            style={{ transform: `scaleX(-1) scale(${hardwareZoomActive || cameraZoom <= 1 ? 1 : cameraZoom})` }}
          />
          {!running && (
            <div className="camera-placeholder">
              <Camera size={34} strokeWidth={1.2} />
              <strong>Live fitting room</strong>
              <p>Press Start Camera, then stand 2–3 steps back so your shoulders and hips are in the frame.</p>
            </div>
          )}
        </div>
        <div className="tryon-controls">
          <div className="tryon-zoom-controls" role="group" aria-label="Camera zoom controls">
            <button
              type="button"
              aria-label="Zoom out"
              title="Zoom out"
              onClick={() => void applyCameraZoom(cameraZoom - 0.1)}
              disabled={!running || cameraZoom <= (hardwareZoomRange?.min ?? 1)}
            >
              <ZoomOut size={17} />
            </button>
            <strong title={zoomModeLabel} aria-live="polite">{cameraZoom.toFixed(1)}x</strong>
            <button
              type="button"
              aria-label="Zoom in"
              title="Zoom in"
              onClick={() => void applyCameraZoom(cameraZoom + 0.1)}
              disabled={!running || cameraZoom >= 1.5}
            >
              <ZoomIn size={17} />
            </button>
            <button
              type="button"
              aria-label="Reset camera zoom"
              title="Reset zoom"
              onClick={() => void applyCameraZoom(1)}
              disabled={!running || cameraZoom === 1}
            >
              <RotateCcw size={16} />
            </button>
          </div>
          <button
            className={`button ${running ? "button--outline" : "button--dark"}`}
            disabled={starting}
            onClick={running ? () => stopCamera() : () => void startCamera()}
          >
            {running ? <CameraOff size={17} /> : <Camera size={17} />}
            {starting ? "PREPARING…" : running ? "STOP CAMERA" : "START CAMERA"}
          </button>
        </div>
        <div className="tryon-status" role={garmentError ? "alert" : "status"}>
          <Move size={17} /> <span>{shownStatus}</span>
        </div>
        <p className="tryon-privacy">
          <ShieldCheck size={14} /> Pose tracking runs in your browser. No camera image is uploaded.
        </p>
      </div>
    </div>
  );
}
