import { CHAT_MAX_LENGTH, PROTOCOL_VERSION } from '@domino/protocol';
import type { JSX } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { StoreApi } from 'zustand/vanilla';
import { type AppState, appStore, useAppStore } from '../../app/store';
import { PT_BR, formatMessage } from '../../i18n/pt-BR';
import type { GameClient } from '../../net/types';

const CHAR_COUNTER_THRESHOLD = 200;

export interface ChatPanelProps {
  client: GameClient;
  store?: StoreApi<AppState>;
  disabled?: boolean;
}

/**
 * Collapsible room chat drawer (bottom sheet on mobile, side drawer on desktop).
 * Renders all user-supplied nicknames and messages strictly as plain text nodes.
 */
export function ChatPanel({
  client,
  store = appStore,
  disabled = false,
}: ChatPanelProps): JSX.Element {
  const chat = useAppStore((s) => s.chat, store);
  const mySeat = useAppStore((s) => s.session?.seat, store);

  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLUListElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const drawerId = useId();

  useEffect(() => {
    if (!chat.isOpen) return;
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [chat.isOpen, chat.messages.length]);

  const handleOpen = (): void => {
    store.getState().setChatOpen(true);
  };

  const handleClose = (): void => {
    store.getState().setChatOpen(false);
  };

  const handleInput = (e: JSX.TargetedEvent<HTMLInputElement, Event>): void => {
    const next = e.currentTarget.value.slice(0, CHAT_MAX_LENGTH);
    setDraft(next);
  };

  const handleSubmit = (e: JSX.TargetedEvent<HTMLFormElement, Event>): void => {
    e.preventDefault();
    if (disabled) return;
    const trimmed = draft.trim().slice(0, CHAT_MAX_LENGTH);
    if (!trimmed) return;
    client.send({
      v: PROTOCOL_VERSION,
      t: 'chat',
      text: trimmed,
    });
    setDraft('');
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: JSX.TargetedKeyboardEvent<HTMLElement>): void => {
    if (e.key === 'Escape' && chat.isOpen) {
      handleClose();
    }
  };

  const trimmedLength = draft.trim().length;
  const showCounter = draft.length >= CHAR_COUNTER_THRESHOLD;
  const unreadAria =
    chat.unreadCount > 0
      ? ` — ${formatMessage(PT_BR.chat.unreadLabel, { count: chat.unreadCount })}`
      : '';

  return (
    <>
      {!chat.isOpen ? (
        <div class="chat-toggle-wrap">
          <button
            type="button"
            class="app-btn app-btn--primary touch-target chat-toggle-btn"
            aria-expanded="false"
            aria-controls={drawerId}
            aria-label={`${PT_BR.chat.openButton}${unreadAria}`}
            onClick={handleOpen}
          >
            <span>{PT_BR.chat.openButton}</span>
            {chat.unreadCount > 0 ? (
              <span class="chat-unread-badge" aria-hidden="true">
                {chat.unreadCount}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}

      {chat.isOpen ? (
        <aside
          id={drawerId}
          class="chat-drawer"
          aria-label={PT_BR.chat.title}
          onKeyDown={handleKeyDown}
        >
          <div class="chat-header">
            <h2 class="chat-title">{PT_BR.chat.title}</h2>
            <button
              type="button"
              class="app-btn touch-target"
              aria-label={PT_BR.chat.closeButton}
              onClick={handleClose}
            >
              {PT_BR.common.close}
            </button>
          </div>

          <p class="chat-notice">{PT_BR.chat.notice}</p>

          <ul
            ref={listRef}
            class="chat-messages"
            role="log"
            aria-live="polite"
            aria-label={PT_BR.chat.title}
          >
            {chat.messages.length === 0 ? (
              <li class="chat-empty">{PT_BR.chat.empty}</li>
            ) : (
              chat.messages.map((item) => {
                const isMine = mySeat !== undefined && item.seat === mySeat;
                return (
                  <li
                    key={item.id}
                    class={`chat-message${isMine ? ' chat-message--mine' : ''}`}
                  >
                    <span class="chat-msg-author">{item.nickname}</span>
                    <p class="chat-msg-text">{item.text}</p>
                  </li>
                );
              })
            )}
          </ul>

          <form class="chat-form" onSubmit={handleSubmit}>
            <div class="chat-input-row">
              <input
                ref={inputRef}
                type="text"
                class="ui-input"
                maxLength={CHAT_MAX_LENGTH}
                value={draft}
                placeholder={PT_BR.chat.placeholder}
                aria-label={PT_BR.chat.placeholder}
                disabled={disabled}
                onInput={handleInput}
              />
              <button
                type="submit"
                class="app-btn app-btn--primary touch-target"
                disabled={disabled || trimmedLength === 0}
              >
                {PT_BR.chat.send}
              </button>
            </div>
            {showCounter ? (
              <span
                class={`chat-counter${
                  draft.length >= CHAT_MAX_LENGTH ? ' chat-counter--limit' : ''
                }`}
                aria-live="polite"
              >
                {formatMessage(PT_BR.chat.charCounter, {
                  count: draft.length,
                  max: CHAT_MAX_LENGTH,
                })}
              </span>
            ) : null}
          </form>
        </aside>
      ) : null}
    </>
  );
}
