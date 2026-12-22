'use client';

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, FileText, Paperclip, Pencil, Reply, Send, Smile, X } from 'lucide-react';
import { Conversation } from '@/types/conversation';
import { AttachmentKind, Message } from '@/types/message';
import { quoteOf } from '@/lib/message-edit';
import {
  ATTACHMENT_ACCEPT,
  MAX_ATTACHMENTS_PER_MESSAGE,
  classifyFile,
} from '@/services/api/attachment.service';
import { InlineError } from '@/components/ui/InlineError';
import { insertAtSelection } from '@/lib/emoji';
import { EmojiPicker } from './EmojiPicker';

// A file picked in the composer, not sent yet
interface SelectedFile {
  file: File;
  kind: AttachmentKind;
  previewUrl?: string;
}

interface ChatInputProps {
  conversation: Conversation;
  conversationName: string;
  // files: already checked with classifyFile
  // replyTo: set while "Đang trả lời" is shown
  onSendMessage: (content: string, files: File[], replyTo?: Message) => void;
  // Presence / typing (usePresence)
  typingUserIds?: string[];
  onTyping?: (conversationId: string) => void;
  onStopTyping?: () => void;
  // Settings: true → Enter sends (Shift+Enter new line); false → Ctrl/⌘+Enter sends
  enterToSend?: boolean;
  // "Trả lời": the next message replies to this one (bar above the composer, ✕ / Esc cancels)
  replyTo?: Message | null;
  // "Sửa": the composer holds this message's text; sending saves it (✕ / Esc cancels)
  editing?: Message | null;
  onCancelCompose?: () => void;
  // Rejects with an Error shown above the composer (the text stays)
  onSaveEdit?: (messageId: string, content: string) => Promise<void>;
  // Display name for a quoted sender ('Bạn' for me)
  nameOf?: (userId: string) => string;
}

/**
 * Composer: text (Enter or Ctrl/⌘+Enter sends, see enterToSend), files picked or pasted (checked with
 * classifyFile, at most MAX_ATTACHMENTS_PER_MESSAGE), emoji (EmojiPicker, inserted at the caret), typing signals
 * and the "đang nhập…" line.
 */
export const ChatInput: React.FC<ChatInputProps> = ({
  conversation,
  conversationName,
  onSendMessage,
  typingUserIds,
  onTyping,
  onStopTyping,
  enterToSend = true,
  replyTo = null,
  editing = null,
  onCancelCompose,
  onSaveEdit,
  nameOf = () => 'Người dùng',
}) => {
  const [inputValue, setInputValue] = useState('');
  // Failed save of an edit, shown above the composer of that message
  const [editError, setEditError] = useState<{ messageId: string; message: string } | null>(null);
  const editErrorMessage = editing && editError?.messageId === editing._id ? editError.message : null;
  const [saving, setSaving] = useState(false);
  // The message the box holds the text of, and what was typed before "Sửa" took the box over
  // (back once the edit is saved or canceled)
  const editingId = editing?._id ?? null;
  const [editState, setEditState] = useState<{ id: string | null; draft: string }>({ id: null, draft: '' });
  if (editState.id !== editingId) {
    const draft = editState.id === null ? inputValue : editState.draft;
    setEditState({ id: editingId, draft });
    setInputValue(editingId ? (editing?.content ?? '') : draft);
    setEditError(null);
  }
  // Picked files belong to one conversation: switching conversation shows an empty selection
  const [selection, setSelection] = useState<{ conversationId: string | null; files: SelectedFile[] }>({
    conversationId: null,
    files: [],
  });
  const selectedFiles = selection.conversationId === conversation._id ? selection.files : [];
  // Rejected files (too many / type / size), shown above the composer of that conversation
  const [fileError, setFileError] = useState<{ conversationId: string; message: string } | null>(null);
  const fileErrorMessage = fileError?.conversationId === conversation._id ? fileError.message : null;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // The picker belongs to one conversation: switching conversation closes it
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const pickerOpen = pickerFor === conversation._id;
  const emojiButtonRef = useRef<HTMLButtonElement>(null);
  // Caret to restore once the text with the picked emoji is rendered
  const pendingCaret = useRef<number | null>(null);
  // Last selection in the message box: the browser may reset it once the focus is in the picker
  const lastSelection = useRef<{ start: number; end: number } | null>(null);

  const resizeInput = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  };

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el || pendingCaret.current === null) return;
    el.setSelectionRange(pendingCaret.current, pendingCaret.current);
    lastSelection.current = { start: pendingCaret.current, end: pendingCaret.current };
    pendingCaret.current = null;
    resizeInput();
  }, [inputValue]);

  // At the caret (or over the selected text): the live one while the box has focus, else the last one seen
  const insertEmoji = (emoji: string) => {
    const el = inputRef.current;
    const focused = !!el && document.activeElement === el;
    const selection = focused
      ? { start: el.selectionStart, end: el.selectionEnd }
      : (lastSelection.current ?? { start: inputValue.length, end: inputValue.length });
    const { text, caret } = insertAtSelection(inputValue, selection.start, selection.end, emoji);
    pendingCaret.current = caret;
    setInputValue(text);
    onTyping?.(conversation._id);
  };

  // Escape / the button: back to typing, except on touch screens (the keyboard would cover the composer)
  const closePicker = useCallback((refocus: boolean) => {
    setPickerFor(null);
    const el = inputRef.current;
    if (!el || !refocus || window.matchMedia?.('(pointer: coarse)').matches) return;
    el.focus();
    // Focus alone may put the caret at the start
    const last = lastSelection.current;
    if (last) el.setSelectionRange(last.start, last.end);
  }, []);

  // Focus input when conversation changes
  useEffect(() => {
    inputRef.current?.focus();
  }, [conversation]);

  // Entering / leaving edit mode: caret at the end of the text now in the box
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    lastSelection.current = { start: el.value.length, end: el.value.length };
    resizeInput();
  }, [editingId]);

  // "Trả lời": type right away
  useEffect(() => {
    if (replyTo) inputRef.current?.focus();
  }, [replyTo]);

  const revokePreviews = (files: SelectedFile[]) =>
    files.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl));

  const addFiles = (list: FileList | File[]) => {
    const current = selectedFiles;
    if (selection.conversationId !== conversation._id) revokePreviews(selection.files);
    const added: SelectedFile[] = [];
    const errors: string[] = [];
    for (const file of Array.from(list)) {
      if (current.length + added.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
        errors.push(`Tối đa ${MAX_ATTACHMENTS_PER_MESSAGE} file mỗi tin nhắn`);
        break;
      }
      const checked = classifyFile(file);
      if (!checked.ok) {
        errors.push(checked.error);
        continue;
      }
      added.push({
        file,
        kind: checked.kind,
        previewUrl: checked.kind === 'image' ? URL.createObjectURL(file) : undefined,
      });
    }
    if (added.length) {
      setSelection({ conversationId: conversation._id, files: [...current, ...added] });
    }
    // Each pick replaces the previous error (or clears it when every file was accepted)
    setFileError(errors.length ? { conversationId: conversation._id, message: errors.join('\n') } : null);
  };

  const removeFile = (index: number) => {
    revokePreviews(selectedFiles.slice(index, index + 1));
    setSelection((prev) => ({ ...prev, files: prev.files.filter((_, i) => i !== index) }));
  };

  // A message with files may lose its caption; any other edit needs text
  const canSaveEdit = !!editing && (!!inputValue.trim() || !!editing.attachments?.length);

  const saveEdit = async () => {
    if (!editing || !onSaveEdit || saving || !canSaveEdit) return;
    const text = inputValue.trim();
    // Nothing changed: just leave edit mode
    if (text === (editing.content ?? '').trim()) {
      onCancelCompose?.();
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      await onSaveEdit(editing._id, text);
      onCancelCompose?.();
    } catch (err: unknown) {
      setEditError({
        messageId: editing._id,
        message: err instanceof Error && err.message ? err.message : 'Không thể sửa tin nhắn',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSend = () => {
    if (editing) {
      void saveEdit();
      return;
    }
    const text = inputValue.trim();
    if (!text && selectedFiles.length === 0) return;
    onSendMessage(
      text,
      selectedFiles.map((f) => f.file),
      replyTo ?? undefined
    );
    if (replyTo) onCancelCompose?.();
    // The message makes its own previews; the composer's are no longer shown
    revokePreviews(selectedFiles);
    setSelection({ conversationId: null, files: [] });
    setFileError(null);
    setInputValue('');
    lastSelection.current = null;
    setPickerFor(null);
    onStopTyping?.();
  };

  const typingText = (() => {
    if (!typingUserIds?.length) return null;
    if (conversation.type !== 'group') return `${conversationName} đang nhập…`;
    const names = typingUserIds.map((id) => {
      const p = conversation.participants.find((m) => m._id === id);
      return p?.displayName || p?.username || 'Ai đó';
    });
    return names.length > 2
      ? `${names[0]}, ${names[1]} và ${names.length - 2} người khác đang nhập…`
      : `${names.join(' và ')} đang nhập…`;
  })();

  return (
    <div className="px-3 sm:px-4 py-3 border-t border-line bg-surface shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {typingText && (
        <p className="mb-1.5 px-1 text-[11px] italic text-fg-muted truncate" aria-live="polite">
          {typingText}
        </p>
      )}
      <InlineError message={fileErrorMessage} onDismiss={() => setFileError(null)} className="mb-2" />
      <InlineError message={editErrorMessage} onDismiss={() => setEditError(null)} className="mb-2" />
      {(editing || replyTo) && (
        <div className="mb-2 flex items-center gap-2 pl-3 pr-1 py-1.5 rounded-xl border-l-2 border-accent bg-surface-2">
          {editing ? (
            <Pencil className="w-4 h-4 shrink-0 text-accent" aria-hidden="true" />
          ) : (
            <Reply className="w-4 h-4 shrink-0 text-accent" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1 text-[12px] leading-snug">
            <p className="font-semibold text-accent truncate">
              {editing ? 'Đang sửa tin nhắn' : `Đang trả lời ${nameOf(String(replyTo!.senderId))}`}
            </p>
            <p className="text-fg-muted truncate">{quoteOf((editing ?? replyTo)!).preview}</p>
          </div>
          <button
            type="button"
            onClick={() => onCancelCompose?.()}
            className="shrink-0 p-2 rounded-lg text-fg-muted hover:text-fg hover:bg-surface"
            title={editing ? 'Hủy sửa' : 'Hủy trả lời'}
            aria-label={editing ? 'Hủy sửa' : 'Hủy trả lời'}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {selectedFiles.length > 0 && !editing && (
        <div className="mb-2 flex gap-2 overflow-x-auto pb-1">
          {selectedFiles.map((f, i) => (
            <div
              key={`${f.file.name}-${f.file.lastModified}-${i}`}
              className="relative shrink-0 w-16 h-16 rounded-xl overflow-hidden border border-line bg-surface-2"
              title={f.file.name}
            >
              {f.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={f.previewUrl} alt={f.file.name} className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-1 px-1 text-fg-muted">
                  <FileText className="w-5 h-5" />
                  <span className="w-full truncate text-center text-[9px]">{f.file.name}</span>
                </div>
              )}
              <button
                type="button"
                onClick={() => removeFile(i)}
                className="absolute top-0.5 right-0.5 p-1 rounded-full bg-black/60 text-white hover:bg-red-600"
                title="Bỏ file"
                aria-label={`Bỏ ${f.file.name}`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="relative flex items-end gap-2">
        {pickerOpen && (
          <EmojiPicker onPick={insertEmoji} onClose={closePicker} anchorRef={emojiButtonRef} />
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            // Same file can be picked again after removing it
            e.target.value = '';
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={!!editing}
          className="shrink-0 w-10 h-10 flex items-center justify-center rounded-xl text-fg-muted hover:text-accent hover:bg-accent-soft transition-colors disabled:opacity-40 disabled:pointer-events-none"
          title="Đính kèm file"
          aria-label="Đính kèm file"
        >
          <Paperclip className="w-5 h-5" aria-hidden="true" />
        </button>
        <button
          ref={emojiButtonRef}
          type="button"
          // A mouse click keeps the focus and the caret in the message box
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => (pickerOpen ? closePicker(true) : setPickerFor(conversation._id))}
          className={`shrink-0 w-10 h-10 flex items-center justify-center rounded-xl transition-colors ${
            pickerOpen ? 'text-accent bg-accent-soft' : 'text-fg-muted hover:text-accent hover:bg-accent-soft'
          }`}
          title="Biểu tượng cảm xúc"
          aria-label="Biểu tượng cảm xúc"
          aria-expanded={pickerOpen}
          aria-haspopup="dialog"
        >
          <Smile className="w-5 h-5" aria-hidden="true" />
        </button>
        <textarea
          ref={inputRef}
          value={inputValue}
          onChange={(e) => {
            setInputValue(e.target.value);
            if (e.target.value.trim()) onTyping?.(conversation._id);
            else onStopTyping?.();
            resizeInput();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && (editing || replyTo) && !pickerOpen) {
              e.preventDefault();
              onCancelCompose?.();
              return;
            }
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            const sends = enterToSend ? !e.shiftKey : e.ctrlKey || e.metaKey;
            if (sends) {
              e.preventDefault();
              handleSend();
              if (inputRef.current) {
                inputRef.current.style.height = 'auto';
              }
            }
          }}
          onSelect={(e) => {
            lastSelection.current = { start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd };
          }}
          onBlur={() => onStopTyping?.()}
          onPaste={(e) => {
            // Pasted images / files become attachments; plain text pastes as usual (an edit keeps its files)
            if (e.clipboardData.files.length > 0 && !editing) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
            }
          }}
          placeholder={
            editing
              ? 'Sửa tin nhắn...'
              : enterToSend
                ? 'Nhập tin nhắn...'
                : 'Nhập tin nhắn... (Ctrl+Enter để gửi)'
          }
          rows={1}
          aria-label="Nội dung tin nhắn"
          className="flex-1 min-w-0 px-4 py-2.5 bg-surface-2 border border-transparent focus:border-primary/50 rounded-xl text-xs text-fg placeholder:text-fg-muted focus:outline-hidden focus:ring-2 focus:ring-primary/20 transition-all disabled:opacity-60 resize-none overflow-y-auto"
          style={{ minHeight: '40px', maxHeight: '120px' }}
        />
        <button
          type="button"
          onClick={handleSend}
          disabled={editing ? !canSaveEdit || saving : !inputValue.trim() && selectedFiles.length === 0}
          className="shrink-0 w-10 h-10 flex items-center justify-center rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-40 disabled:cursor-not-allowed text-on-primary transition-colors"
          title={editing ? 'Lưu tin nhắn' : 'Gửi tin nhắn'}
          aria-label={editing ? 'Lưu tin nhắn' : 'Gửi tin nhắn'}
        >
          {editing ? <Check className="w-4 h-4" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
};
