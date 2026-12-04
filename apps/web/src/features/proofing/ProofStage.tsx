import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NewAnnotation, ProofAnnotation } from "./api";
import { ProofAnnotationLayer, type Tool } from "./ProofAnnotationLayer";

export type { Tool };

/**
 * Single-page image with an SVG overlay. Coordinates are normalized 0–1 against
 * the rendered image box, so markers stay put at any zoom.
 */
export function ProofStage({
  imageUrl,
  imageKey,
  filename,
  annotations,
  selectedId,
  scrollToSelected,
  tool,
  zoom,
  imageFailed,
  saving,
  saveError,
  onSelect,
  onCancelTool,
  onCreate,
  onImageError,
  onRetryImage,
}: {
  imageUrl: string | null;
  imageKey: string;
  filename: string;
  annotations: ProofAnnotation[];
  selectedId: string | null;
  scrollToSelected: boolean;
  tool: Tool;
  zoom: number;
  imageFailed: boolean;
  saving: boolean;
  saveError?: string;
  onSelect: (id: string | null) => void;
  onCancelTool: () => void;
  onCreate: (input: NewAnnotation) => Promise<boolean>;
  onImageError: () => void;
  onRetryImage: () => void;
}) {
  const { t } = useTranslation("proofing");
  const [naturalWidth, setNaturalWidth] = useState(0);
  const placing = tool !== "select";
  const pageAnnotations = annotations.filter((row) => row.page === 1);
  const sizing = naturalWidth
    ? { width: `${zoom * 100}%`, maxWidth: `${naturalWidth * zoom}px` }
    : { width: "100%" };

  useEffect(() => {
    setNaturalWidth(0);
  }, [imageKey, imageUrl]);

  if (imageFailed) {
    return (
      <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-3 text-center">
        <p className="text-body text-neutral-700">{t("imageFailed")}</p>
        <button
          type="button"
          className="rounded border border-neutral-300 bg-white px-3 py-1.5 text-caption font-medium text-neutral-900 hover:bg-neutral-50"
          onClick={onRetryImage}
        >
          {t("retry")}
        </button>
      </div>
    );
  }

  return (
    <div className="relative mx-auto" style={sizing}>
      {imageUrl ? (
        <img
          key={imageKey}
          src={imageUrl}
          alt={filename}
          draggable={false}
          className="block h-auto w-full select-none bg-white"
          onLoad={(event) => setNaturalWidth(event.currentTarget.naturalWidth)}
          onError={onImageError}
        />
      ) : null}
      {!naturalWidth ? (
        <p className="py-16 text-center text-caption text-neutral-500">{t("imageLoading")}</p>
      ) : (
        <div className="absolute inset-0">
          <ProofAnnotationLayer
            page={1}
            pageLabel={t("stage.label", { name: filename })}
            annotations={pageAnnotations}
            selectedId={selectedId}
            scrollToSelected={scrollToSelected}
            tool={tool}
            placing={placing}
            saving={saving}
            saveError={saveError}
            onSelect={onSelect}
            onCancelTool={onCancelTool}
            onCreate={onCreate}
          />
        </div>
      )}
    </div>
  );
}
