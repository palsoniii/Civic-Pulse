import axios from 'axios';
import apiClient from './client';
import type { PhotoUpload } from '@/types';

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_PHOTOS = 5;

/** How far one photo got, so that trying again continues instead of using up another of the five places */
export interface UploadAttempt {
  id: string;
  url: string;
  fields: Record<string, string>;
  sent: boolean;
}

export const mediaApi = {
  getUploads: (complaintId: string) =>
    apiClient.get<PhotoUpload[]>('/media/uploads', { params: { complaintId } }),

  start: async (complaintId: string, file: File): Promise<UploadAttempt> => {
    const { data } = await apiClient.post<Omit<UploadAttempt, 'sent'>>('/media/uploads', {
      complaintId,
      contentType: file.type,
      size: file.size,
    });
    return { ...data, sent: false };
  },

  /** Straight to storage. Not through apiClient: the access token is none of its business. */
  send: ({ url, fields }: UploadAttempt, file: File, onProgress: (percent: number) => void) => {
    const form = new FormData();
    Object.entries(fields).forEach(([name, value]) => form.append(name, value));
    form.append('file', file); // must be last
    return axios.post(url, form, {
      onUploadProgress: ({ loaded, total }) => onProgress(total ? Math.round((loaded / total) * 100) : 0),
    });
  },

  confirm: (id: string) => apiClient.post(`/media/uploads/${id}/confirm`),
};
