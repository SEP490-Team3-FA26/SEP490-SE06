export type FeedbackTone = 'info' | 'success' | 'warning' | 'danger';

export interface DialogOptions {
  title?: string;
  message: string;
  tone?: FeedbackTone;
  confirmText?: string;
  cancelText?: string;
}

export interface ToastItem {
  id: string;
  title?: string;
  message: string;
  tone: FeedbackTone;
  duration: number;
}

export interface DialogRequest {
  id: string;
  mode: 'alert' | 'confirm';
  title: string;
  message: string;
  tone: FeedbackTone;
  confirmText: string;
  cancelText: string;
  resolve: (value: boolean) => void;
}

export interface FeedbackState {
  toasts: ToastItem[];
  dialogs: DialogRequest[];
}

type FeedbackListener = (state: FeedbackState) => void;

const DEFAULT_TOAST_DURATION = 4000;

let state: FeedbackState = {
  toasts: [],
  dialogs: [],
};

const listeners = new Set<FeedbackListener>();
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

function emit() {
  const snapshot: FeedbackState = {
    toasts: [...state.toasts],
    dialogs: [...state.dialogs],
  };
  listeners.forEach((listener) => listener(snapshot));
}

function createId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function addToast(tone: FeedbackTone, message: string, title?: string, duration = DEFAULT_TOAST_DURATION) {
  const id = createId('toast');
  const nextToast: ToastItem = { id, tone, message, title, duration };
  state = {
    ...state,
    toasts: [...state.toasts, nextToast],
  };
  emit();

  if (duration > 0) {
    const timer = setTimeout(() => {
      dismissToast(id);
    }, duration);
    toastTimers.set(id, timer);
  }

  return id;
}

export function dismissToast(id: string) {
  const timer = toastTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    toastTimers.delete(id);
  }
  state = {
    ...state,
    toasts: state.toasts.filter((t) => t.id !== id),
  };
  emit();
}

function enqueueDialog(mode: 'alert' | 'confirm', input: string | DialogOptions): Promise<boolean> {
  const opts: DialogOptions = typeof input === 'string' ? { message: input } : input;
  const defaultTitle =
    mode === 'confirm'
      ? opts.tone === 'danger'
        ? 'Cảnh báo xác nhận'
        : 'Xác nhận thao tác'
      : opts.tone === 'danger' || opts.tone === 'warning'
        ? 'Thông báo'
        : 'Thông báo hệ thống';

  return new Promise<boolean>((resolve) => {
    const req: DialogRequest = {
      id: createId('dialog'),
      mode,
      title: opts.title ?? defaultTitle,
      message: opts.message,
      tone: opts.tone ?? 'info',
      confirmText: opts.confirmText ?? (mode === 'confirm' ? 'Xác nhận' : 'Đã hiểu'),
      cancelText: opts.cancelText ?? 'Hủy',
      resolve,
    };

    state = {
      ...state,
      dialogs: [...state.dialogs, req],
    };
    emit();
  });
}

export function resolveCurrentDialog(confirmed: boolean, dialogId?: string) {
  const [current, ...rest] = state.dialogs;
  if (!current) return;
  if (dialogId && current.id !== dialogId) return;

  state = {
    ...state,
    dialogs: rest,
  };
  emit();
  current.resolve(confirmed);
}

export function subscribeFeedback(listener: FeedbackListener): () => void {
  listeners.add(listener);
  listener({
    toasts: [...state.toasts],
    dialogs: [...state.dialogs],
  });
  return () => {
    listeners.delete(listener);
  };
}

export const appToast = {
  success: (message: string, title?: string, duration?: number) =>
    addToast('success', message, title ?? 'Thành công', duration),
  error: (message: string, title?: string, duration?: number) =>
    addToast('danger', message, title ?? 'Có lỗi xảy ra', duration),
  warning: (message: string, title?: string, duration?: number) =>
    addToast('warning', message, title ?? 'Cảnh báo', duration),
  info: (message: string, title?: string, duration?: number) =>
    addToast('info', message, title ?? 'Thông báo', duration),
};

export const appDialog = {
  alert: async (input: string | DialogOptions): Promise<void> => {
    await enqueueDialog('alert', input);
  },
  confirm: (input: string | DialogOptions): Promise<boolean> => {
    return enqueueDialog('confirm', input);
  },
};
