"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { confirmAction } from "@/components/confirm-dialog";
import {
  deleteNotification, findTaskMonth, loadNotifications, markNotificationsRead, syncNotifications,
  type UserNotification,
} from "@/supabase/notifications-api";
import "./notifications.css";

export type TaskFocus = { taskId: number; month: string; nonce: number };

const refreshMs = 45000;

export function useNotifications(userId: string) {
  const [items, setItems] = useState<UserNotification[]>([]);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const sequence = useRef(0);

  const reload = useCallback(async (sync = false) => {
    const current = ++sequence.current;
    try {
      if (sync) await syncNotifications();
      const result = await loadNotifications();
      if (current !== sequence.current) return;
      setItems(result.items);
      setAvailable(result.available);
      setError("");
    } catch (cause) {
      if (current === sequence.current) setError(cause instanceof Error ? cause.message : "Không thể tải thông báo.");
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!userId) return;
    const first = window.setTimeout(() => void reload(true), 0);
    const timer = window.setInterval(() => void reload(true), refreshMs);
    const onVisible = () => { if (document.visibilityState === "visible") void reload(true); };
    document.addEventListener("visibilitychange", onVisible);
    const counter = sequence;
    return () => {
      counter.current++;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [userId, reload]);

  const markRead = useCallback(async (ids: number[]) => {
    const unread = ids.filter((id) => items.some((item) => item.id === id && !item.read_at));
    if (!unread.length) return;
    const now = new Date().toISOString();
    setItems((rows) => rows.map((row) => unread.includes(row.id) ? { ...row, read_at: now } : row));
    try { await markNotificationsRead(unread); } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Không thể cập nhật thông báo.");
      void reload();
    }
  }, [items, reload]);

  const remove = useCallback(async (id: number) => {
    setItems((rows) => rows.filter((row) => row.id !== id));
    try { await deleteNotification(id); } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Không thể xóa thông báo.");
      void reload();
    }
  }, [reload]);

  return { items, available, loading, error, unread: items.filter((item) => !item.read_at).length, reload, markRead, remove };
}

export type NotificationFeed = ReturnType<typeof useNotifications>;

function relativeTime(value: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000));
  if (minutes < 1) return "Vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} ngày trước`;
  return new Date(value).toLocaleDateString("vi-VN");
}

export default function NotificationCenter({ feed, canOpenTasks, onOpenTask }: {
  feed: NotificationFeed;
  canOpenTasks: boolean;
  onOpenTask: (focus: Omit<TaskFocus, "nonce">) => void;
}) {
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [message, setMessage] = useState("");
  const [opening, setOpening] = useState<number | null>(null);
  const rows = onlyUnread ? feed.items.filter((item) => !item.read_at) : feed.items;

  async function openTask(item: UserNotification) {
    if (item.task_id === null || opening !== null) return;
    setOpening(item.id);
    setMessage("");
    try {
      const month = await findTaskMonth(item.task_id);
      if (!month) {
        setMessage("Công việc này không còn tồn tại hoặc bạn không còn quyền xem.");
        return;
      }
      void feed.markRead([item.id]);
      onOpenTask({ taskId: item.task_id, month });
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Không thể mở công việc.");
    } finally {
      setOpening(null);
    }
  }

  async function removeAll() {
    if (!await confirmAction({
      title: "Xóa các thông báo đã đọc?", confirmLabel: "Xóa", cancelLabel: "Giữ lại", tone: "danger",
      message: "Chỉ các thông báo đã đọc của bạn bị xóa. Việc này không thể hoàn tác.",
    })) return;
    for (const item of feed.items.filter((row) => row.read_at)) await feed.remove(item.id);
  }

  return (
    <section className="notify" aria-labelledby="notify-title">
      <header className="notify__head">
        <div>
          <span className="eyebrow">WORKSPACE · THÔNG BÁO</span>
          <h1 id="notify-title">Thông báo</h1>
          <p>Hệ thống tự gửi khi bạn được phân việc hoặc công việc tháng sắp hết hạn.</p>
        </div>
        <div className="notify__actions">
          <button type="button" className="button button--secondary" disabled={!feed.unread} onClick={() => void feed.markRead(feed.items.map((item) => item.id))}>
            Đánh dấu đã đọc tất cả
          </button>
          <button type="button" className="button button--secondary" disabled={!feed.items.some((item) => item.read_at)} onClick={() => void removeAll()}>
            Xóa thông báo đã đọc
          </button>
        </div>
      </header>
      <div className="notify__tabs" role="group" aria-label="Lọc thông báo">
        <button type="button" aria-pressed={!onlyUnread} onClick={() => setOnlyUnread(false)}>Tất cả ({feed.items.length})</button>
        <button type="button" aria-pressed={onlyUnread} onClick={() => setOnlyUnread(true)}>Chưa đọc ({feed.unread})</button>
      </div>
      {(feed.error || message) && <p className="inline-message" role="alert">{message || feed.error}</p>}
      {!feed.available && <p className="inline-message" role="alert">Chưa có bảng thông báo trên Supabase. Hãy chạy supabase/user-notifications.sql.</p>}
      {feed.loading && <p className="notify__state" role="status">Đang tải thông báo...</p>}
      {!feed.loading && feed.available && rows.length === 0 && (
        <div className="notify__empty">
          <span aria-hidden="true">◌</span>
          <strong>{onlyUnread ? "Bạn đã đọc hết thông báo" : "Chưa có thông báo nào"}</strong>
          <p>Thông báo mới sẽ xuất hiện ở đây khi có người phân việc cho bạn hoặc khi công việc tháng sắp đến hạn.</p>
        </div>
      )}
      <ul className="notify__list">
        {rows.map((item) => (
          <li key={item.id} className={`notify__item notify__item--${item.kind}${item.read_at ? "" : " notify__item--unread"}`}>
            <span className="notify__icon" aria-hidden="true">{item.kind === "task_deadline" ? "◷" : "◆"}</span>
            <div className="notify__content">
              <div className="notify__meta">
                <strong>{item.title}</strong>
                <time dateTime={item.created_at}>{relativeTime(item.created_at)}</time>
              </div>
              <p>{item.body}</p>
              {item.task_title && <p className="notify__task">{item.task_title}</p>}
              <div className="notify__buttons">
                {item.task_id !== null && canOpenTasks && (
                  <button type="button" className="button button--primary" disabled={opening !== null} onClick={() => void openTask(item)}>
                    {opening === item.id ? "Đang mở..." : "Đi đến công việc →"}
                  </button>
                )}
                {!item.read_at && <button type="button" className="text-button" onClick={() => void feed.markRead([item.id])}>Đã đọc</button>}
                <button type="button" className="text-button text-button--danger" onClick={() => void feed.remove(item.id)}>Xóa</button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
