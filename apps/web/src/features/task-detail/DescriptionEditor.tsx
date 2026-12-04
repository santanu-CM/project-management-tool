import { useEffect, useRef, type ReactNode } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import { useTranslation } from "react-i18next";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
} from "lucide-react";
import { sanitizeDescriptionHtml } from "../../lib/html";

function ToolbarButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex h-6 w-6 items-center justify-center rounded-sm ${
        active ? "bg-brand-50 text-brand-500" : "text-neutral-700 hover:text-neutral-900"
      } disabled:cursor-not-allowed disabled:opacity-50`}
    >
      {children}
    </button>
  );
}

export function DescriptionEditor({
  value,
  disabled,
  placeholder,
  onSave,
}: {
  value: string;
  disabled: boolean;
  placeholder: string;
  onSave: (html: string) => void;
}) {
  const { t } = useTranslation("task");
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    extensions: [
      StarterKit.configure({
        heading: false,
        code: false,
        codeBlock: false,
        blockquote: false,
        horizontalRule: false,
        strike: false,
        underline: false,
        link: {
          openOnClick: false,
          HTMLAttributes: {
            rel: "noopener noreferrer",
            target: "_blank",
          },
        },
      }),
      TextAlign.configure({ types: ["paragraph"] }),
    ],
    content: value || "",
    editable: !disabled,
    onBlur: ({ editor: instance }) => {
      if (disabled) {
        return;
      }
      onSaveRef.current(instance.getHTML());
    },
    editorProps: {
      attributes: {
        class: "rich-text min-h-20 text-body text-neutral-900",
      },
    },
  });

  useEffect(() => {
    if (!editor) {
      return;
    }
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor || editor.isFocused) {
      return;
    }
    const next = value || "";
    if (sanitizeDescriptionHtml(editor.getHTML()) !== sanitizeDescriptionHtml(next)) {
      editor.commands.setContent(next, { emitUpdate: false });
    }
  }, [editor, value]);

  const setLink = () => {
    if (!editor) {
      return;
    }
    if (editor.isActive("link")) {
      editor.chain().focus().unsetLink().run();
      return;
    }
    const href = window.prompt(t("linkPrompt"), "https://");
    if (!href) {
      return;
    }
    editor.chain().focus().setLink({ href }).run();
  };

  if (!editor) {
    return <div className="field mt-1 min-h-20" />;
  }

  return (
    <div className="mt-1">
      <div className="mb-1 flex flex-wrap items-center gap-0.5">
        <ToolbarButton
          label={t("toolbarBold")}
          active={editor.isActive("bold")}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold size={14} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label={t("toolbarItalic")}
          active={editor.isActive("italic")}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic size={14} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton label={t("toolbarLink")} active={editor.isActive("link")} disabled={disabled} onClick={setLink}>
          <LinkIcon size={14} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label={t("toolbarBullet")}
          active={editor.isActive("bulletList")}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List size={14} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label={t("toolbarNumbered")}
          active={editor.isActive("orderedList")}
          disabled={disabled}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered size={14} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label={t("toolbarAlignLeft")}
          active={editor.isActive({ textAlign: "left" })}
          disabled={disabled}
          onClick={() => editor.chain().focus().setTextAlign("left").run()}
        >
          <AlignLeft size={14} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label={t("toolbarAlignCenter")}
          active={editor.isActive({ textAlign: "center" })}
          disabled={disabled}
          onClick={() => editor.chain().focus().setTextAlign("center").run()}
        >
          <AlignCenter size={14} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label={t("toolbarAlignRight")}
          active={editor.isActive({ textAlign: "right" })}
          disabled={disabled}
          onClick={() => editor.chain().focus().setTextAlign("right").run()}
        >
          <AlignRight size={14} strokeWidth={2} />
        </ToolbarButton>
      </div>
      <div className="field relative">
        {editor.isEmpty ? (
          <span className="pointer-events-none absolute left-2 top-1.5 text-body text-neutral-500">{placeholder}</span>
        ) : null}
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
