import { useEffect, useRef, useState } from "react";
import { Eye, MessageSquareDot, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ActionsMenu } from "../shell/ActionsMenu";
import type { TaskAttachment } from "./api";
import { attachmentTypeIcon } from "./fileIcons";
import { ALLOWED_ATTACHMENT_TYPES, isImageAttachmentType } from "./files";
import { isPdfProofContentType } from "../proofing/proofHelpers";

function AttachmentTile({
  attachment,
  canWrite,
  pending,
  getPreviewUrl,
  onView,
  onOpenProof,
  onDelete,
}: {
  attachment: TaskAttachment;
  canWrite: boolean;
  pending: boolean;
  getPreviewUrl: (attachment: TaskAttachment) => Promise<string>;
  onView: (attachment: TaskAttachment) => void;
  onOpenProof?: (attachment: TaskAttachment) => void;
  onDelete?: (attachment: TaskAttachment) => void;
}) {
  const { t } = useTranslation("task");
  const image = isImageAttachmentType(attachment.contentType);
  const proofable = image || isPdfProofContentType(attachment.contentType);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const Icon = attachmentTypeIcon(attachment.contentType, attachment.originalFilename);

  useEffect(() => {
    if (!image) {
      return;
    }
    let cancelled = false;
    void getPreviewUrl(attachment).then((url) => {
      if (!cancelled) {
        setPreviewUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [attachment, getPreviewUrl, image]);

  const menuItems = [
    {
      id: "view",
      label: t("fileView"),
      icon: Eye,
      onSelect: () => onView(attachment),
    },
    ...(proofable && onOpenProof
      ? [
          {
            id: "proof",
            label: t("fileOpenProof"),
            icon: MessageSquareDot,
            onSelect: () => onOpenProof(attachment),
          },
        ]
      : []),
    ...(canWrite && onDelete
      ? [
          {
            id: "delete",
            label: t("fileDelete"),
            icon: Trash2,
            danger: true,
            onSelect: () => onDelete(attachment),
          },
        ]
      : []),
  ];

  return (
    <li className="relative border border-neutral-200 bg-white">
      <button
        type="button"
        title={attachment.originalFilename}
        className="flex w-full flex-col overflow-hidden text-left hover:bg-neutral-50"
        onClick={() => onView(attachment)}
      >
        <div className="flex h-24 items-center justify-center bg-neutral-50">
          {image && previewUrl ? (
            <img src={previewUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <Icon size={28} strokeWidth={1.75} className="text-neutral-500" aria-hidden />
          )}
        </div>
        <span className="line-clamp-2 break-all px-1.5 py-1 pr-8 text-caption text-neutral-700">
          {attachment.originalFilename}
        </span>
      </button>
      <div className="absolute right-0.5 top-0.5">
        <ActionsMenu label={t("fileActions")} items={menuItems} disabled={pending} />
      </div>
    </li>
  );
}

export function AttachmentsSection({
  attachments,
  canWrite,
  pending,
  error,
  onUpload,
  onDownload,
  onDelete,
  onPreviewUrl,
  onOpenProof,
}: {
  attachments: TaskAttachment[];
  canWrite: boolean;
  pending: boolean;
  error?: string;
  onUpload: (file: File) => Promise<void>;
  onDownload: (attachment: TaskAttachment) => Promise<void>;
  onDelete?: (attachment: TaskAttachment) => Promise<void>;
  onPreviewUrl: (attachment: TaskAttachment) => Promise<string>;
  onOpenProof?: (attachment: TaskAttachment) => void;
}) {
  const { t } = useTranslation("task");
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <section className="section-well">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-label font-medium text-neutral-900">{t("attachmentsTitle")}</h3>
        {canWrite ? (
          <>
            <input
              ref={inputRef}
              type="file"
              accept={ALLOWED_ATTACHMENT_TYPES.join(",")}
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) {
                  return;
                }
                void onUpload(file);
              }}
            />
            <button
              type="button"
              disabled={pending}
              className="text-caption font-medium text-brand-500 hover:text-brand-600 disabled:text-neutral-500"
              onClick={() => inputRef.current?.click()}
            >
              {t("attachFiles")}
            </button>
          </>
        ) : null}
      </div>
      {attachments.length === 0 ? (
        <p className="mt-2 text-caption text-neutral-500">{t("attachmentsEmpty")}</p>
      ) : (
        <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {attachments.map((attachment) => (
            <AttachmentTile
              key={attachment.id}
              attachment={attachment}
              canWrite={canWrite}
              pending={pending}
              getPreviewUrl={onPreviewUrl}
              onView={(row) => {
                void onDownload(row);
              }}
              onOpenProof={onOpenProof}
              onDelete={
                onDelete
                  ? (row) => {
                      if (!window.confirm(t("fileDeleteConfirm", { name: row.originalFilename }))) {
                        return;
                      }
                      void onDelete(row);
                    }
                  : undefined
              }
            />
          ))}
        </ul>
      )}
      {error ? (
        <p className="mt-2 text-caption text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
