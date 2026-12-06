import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Image, PanResponder, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import {
  Canvas,
  ImageFormat,
  PaintStyle,
  Path as SkiaPathNode,
  Skia,
  StrokeCap,
  StrokeJoin,
  type SkImage,
  type SkPaint,
  type SkSurface,
} from "@shopify/react-native-skia";

/**
 * Draw-your-signature box. First used by the Asset preview (signature saved per
 * report as appraiser_signature_data_url); the Salvage preview uses it too
 * (owner, 2026-12-05: "E-signature like Asset Appraisal? ... Yes, add it").
 */

const SIGNATURE_OUTPUT_WIDTH = 900;
const SIGNATURE_OUTPUT_HEIGHT = 260;
type SignaturePoint = { x: number; y: number };
type SignatureStroke = SignaturePoint[];

const clampSignaturePoint = (value: number) => Math.max(0, Math.min(1, value));

const buildSignaturePath = (
  stroke: SignatureStroke,
  width: number,
  height: number
) => {
  const path = Skia.Path.Make();
  const [firstPoint] = stroke;
  if (!firstPoint) return path;

  path.moveTo(firstPoint.x * width, firstPoint.y * height);
  if (stroke.length === 1) {
    path.lineTo(firstPoint.x * width + 0.1, firstPoint.y * height + 0.1);
    return path;
  }

  for (let i = 1; i < stroke.length; i += 1) {
    const point = stroke[i];
    path.lineTo(point.x * width, point.y * height);
  }
  return path;
};

interface SignaturePadProps {
  value?: string;
  disabled?: boolean;
  themeColor: string;
  onChange: (value: string | null) => void;
  /** The line under the title: where this signature is printed. */
  description?: string;
  /** The line under the box once a signature is drawn, and while it is empty. */
  signedText?: string;
  emptyText?: string;
}

const AppraiserSignaturePad = ({
  value,
  disabled,
  themeColor,
  onChange,
  description = "Added to the DOCX appraisal signature areas.",
  signedText = "Signature ready. Save changes to keep it.",
  emptyText = "Draw, then tap Save.",
}: SignaturePadProps) => {
  const [strokes, setStrokes] = useState<SignatureStroke[]>([]);
  const [canvasSize, setCanvasSize] = useState({ width: 1, height: 1 });
  const strokesRef = useRef<SignatureStroke[]>([]);
  const drawingRef = useRef(false);
  const lastExport = useRef("");

  useEffect(() => {
    if ((value || "") === lastExport.current || !strokesRef.current.length) return;
    drawingRef.current = false;
    strokesRef.current = [];
    setStrokes([]);
  }, [value]);

  const exportSignature = useCallback(
    (nextStrokes: SignatureStroke[]) => {
      let surface: SkSurface | null = null;
      let paint: SkPaint | undefined;
      let snapshot: SkImage | undefined;
      try {
        // Commit the complete drawing before the report's Save action can run.
        surface = Skia.Surface.MakeOffscreen(SIGNATURE_OUTPUT_WIDTH, SIGNATURE_OUTPUT_HEIGHT);
        if (!surface) throw new Error("Unable to render signature.");
        paint = Skia.Paint();
        const canvas = surface.getCanvas();
        canvas.clear(Skia.Color("transparent"));
        paint.setAntiAlias(true);
        paint.setColor(Skia.Color("#111827"));
        paint.setStyle(PaintStyle.Stroke);
        paint.setStrokeWidth(9);
        paint.setStrokeCap(StrokeCap.Round);
        paint.setStrokeJoin(StrokeJoin.Round);
        for (const stroke of nextStrokes) {
          const path = buildSignaturePath(stroke, SIGNATURE_OUTPUT_WIDTH, SIGNATURE_OUTPUT_HEIGHT);
          try {
            canvas.drawPath(path, paint);
          } finally {
            path.dispose();
          }
        }
        surface.flush();
        snapshot = surface.makeImageSnapshot();
        const base64 = snapshot.encodeToBase64(ImageFormat.PNG, 100);
        if (!base64) throw new Error("Unable to encode signature.");
        lastExport.current = `data:image/png;base64,${base64}`;
        onChange(lastExport.current);
      } catch (error) {
        console.error("[PreviewSignature] Export failed:", error);
        Alert.alert("Signature", "Unable to save the signature. Please try again.");
      } finally {
        snapshot?.dispose();
        paint?.dispose();
        surface?.dispose();
      }
    },
    [onChange]
  );

  const getPoint = useCallback(
    (locationX: number, locationY: number): SignaturePoint => ({
      x: clampSignaturePoint(locationX / Math.max(canvasSize.width, 1)),
      y: clampSignaturePoint(locationY / Math.max(canvasSize.height, 1)),
    }),
    [canvasSize.height, canvasSize.width]
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !disabled,
        onMoveShouldSetPanResponder: () => !disabled,
        onPanResponderGrant: (event) => {
          if (disabled) return;
          drawingRef.current = true;
          const point = getPoint(
            event.nativeEvent.locationX,
            event.nativeEvent.locationY
          );
          const nextStrokes = [...strokesRef.current, [point]];
          strokesRef.current = nextStrokes;
          setStrokes(nextStrokes);
        },
        onPanResponderMove: (event) => {
          if (disabled || !drawingRef.current) return;
          const point = getPoint(
            event.nativeEvent.locationX,
            event.nativeEvent.locationY
          );
          const nextStrokes = [...strokesRef.current];
          const lastStroke = [...(nextStrokes[nextStrokes.length - 1] || [])];
          const previous = lastStroke[lastStroke.length - 1];
          if (
            previous &&
            Math.abs(previous.x - point.x) < 0.002 &&
            Math.abs(previous.y - point.y) < 0.002
          ) {
            return;
          }
          lastStroke.push(point);
          nextStrokes[nextStrokes.length - 1] = lastStroke;
          strokesRef.current = nextStrokes;
          setStrokes(nextStrokes);
        },
        onPanResponderRelease: () => {
          if (!drawingRef.current) return;
          drawingRef.current = false;
          if (!disabled) exportSignature(strokesRef.current);
        },
        onPanResponderTerminate: () => {
          if (!drawingRef.current) return;
          drawingRef.current = false;
          if (!disabled) exportSignature(strokesRef.current);
        },
      }),
    [disabled, exportSignature, getPoint]
  );

  const handleClear = () => {
    if (disabled) return;
    lastExport.current = "";
    drawingRef.current = false;
    strokesRef.current = [];
    setStrokes([]);
    onChange(null);
  };
  const canClear = !disabled && (!!value || strokes.length > 0);

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>Appraiser Signature</Text>
          <Text style={styles.subtitle}>{description}</Text>
        </View>
        <TouchableOpacity
          style={[
            styles.clearBtn,
            !canClear && styles.clearBtnDisabled,
          ]}
          onPress={handleClear}
          disabled={!canClear}
          activeOpacity={0.85}
        >
          <Feather name="x" size={14} color="#374151" />
          <Text style={styles.clearText}>Clear</Text>
        </TouchableOpacity>
      </View>
      <View
        testID="appraiser-signature-area"
        style={styles.canvasWrap}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setCanvasSize({
            width: Math.max(width, 1),
            height: Math.max(height, 1),
          });
        }}
        {...panResponder.panHandlers}
      >
        <View pointerEvents="none" style={styles.canvasContent}>
          {value && strokes.length === 0 ? (
            <Image
              source={{ uri: value }}
              resizeMode="contain"
              style={styles.previewImage}
            />
          ) : null}
          <Canvas style={styles.canvas}>
            {strokes.map((stroke, index) => (
              <SkiaPathNode
                key={`signature-${index}`}
                path={buildSignaturePath(stroke, canvasSize.width, canvasSize.height)}
                color="#111827"
                style="stroke"
                strokeWidth={4}
                strokeCap="round"
                strokeJoin="round"
              />
            ))}
          </Canvas>
          {!value && strokes.length === 0 ? (
            <Text style={styles.placeholder}>Draw signature here</Text>
          ) : null}
        </View>
      </View>
      <Text style={[styles.status, value ? { color: themeColor } : null]}>
        {value ? signedText : emptyText}
      </Text>
    </View>
  );
};

export default AppraiserSignaturePad;

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#E5E7EB",
    padding: 12,
    marginBottom: 14,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: 10,
  },
  headerText: {
    flex: 1,
  },
  title: {
    fontSize: 14,
    fontWeight: "800",
    color: "#111827",
  },
  subtitle: {
    fontSize: 12,
    color: "#6B7280",
    lineHeight: 17,
    marginTop: 2,
  },
  clearBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#D1D5DB",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 4,
    backgroundColor: "#F9FAFB",
  },
  clearBtnDisabled: {
    opacity: 0.45,
  },
  clearText: {
    fontSize: 12,
    fontWeight: "800",
    color: "#374151",
  },
  canvasWrap: {
    height: 150,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: "#CBD5E1",
    backgroundColor: "#F8FAFC",
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  canvas: {
    ...StyleSheet.absoluteFillObject,
  },
  canvasContent: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  previewImage: {
    ...StyleSheet.absoluteFillObject,
    width: "100%",
    height: "100%",
  },
  placeholder: {
    fontSize: 13,
    fontWeight: "700",
    color: "#94A3B8",
  },
  status: {
    marginTop: 8,
    fontSize: 12,
    color: "#6B7280",
    fontWeight: "700",
  },
});
