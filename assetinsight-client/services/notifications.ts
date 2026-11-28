import API, { type RetriableAxiosConfig } from "@/lib/api";
import { captureAuthSession, type AuthSessionSnapshot } from "@/lib/auth-storage";

export type WorkspaceNotification = {
  id: string;
  category?: string;
  type?: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  createdAt: string;
  readAt?: string | null;
  read: boolean;
};

export type NotificationPage = {
  items: WorkspaceNotification[];
  unreadCount: number;
  page: number;
  limit: number;
  total: number;
};

const notificationPath = (page = 1, limit = 20) => `/notifications?page=${page}&limit=${limit}`;
export const notificationCacheKey = (page = 1, limit = 20, ownerId?: string) =>
  ownerId ? `${notificationPath(page, limit)}&cacheOwner=${encodeURIComponent(ownerId)}` : notificationPath(page, limit);

export const NotificationsService = {
  async list(page = 1, limit = 20): Promise<NotificationPage> {
    const { data } = await API.get<NotificationPage>(
      notificationPath(page, limit)
    );
    return data;
  },

  async markRead(id: string): Promise<void> {
    await API.patch(`/notifications/${id}/read`);
  },

  async markAllRead(): Promise<void> {
    await API.patch("/notifications/read-all");
  },

  async remove(id: string, session: AuthSessionSnapshot = captureAuthSession()): Promise<void> {
    const config: RetriableAxiosConfig = { _authSession: session };
    const { data } = await API.delete<{ message?: string }>(`/notifications/${encodeURIComponent(id)}`, config);
    if (data?.message !== "Notification deleted") {
      throw new Error("Notification deletion could not be confirmed.");
    }
  },
};
