import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { MAX_PHOTOS, MAX_PHOTO_BYTES, PHOTO_TYPES, mediaApi, type UploadAttempt } from '@/api/media.api';
import { getErrorMessage } from '@/utils/errorMessage';

export interface Photo {
  key: string;
  file: File;
  preview: string;
  status: 'chosen' | 'uploading' | 'done' | 'failed';
  progress: number;
  error?: string;
}

/** The photos of one complaint form: choosing, removing and uploading them. */
export function usePhotos() {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [error, setError] = useState<string>();
  const attempts = useRef(new Map<string, UploadAttempt>());
  const previews = useRef(new Set<string>());

  useEffect(() => {
    const urls = previews.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const update = (key: string, change: Partial<Photo>) =>
    setPhotos((all) => all.map((photo) => (photo.key === key ? { ...photo, ...change } : photo)));

  const add = (files: File[]) => {
    const problems: string[] = [];
    const good = files.filter((file) => {
      if (!PHOTO_TYPES.includes(file.type)) problems.push(`${file.name} is not a JPEG, PNG or WebP photo.`);
      else if (file.size > MAX_PHOTO_BYTES) problems.push(`${file.name} is larger than 10 MB.`);
      else if (file.size === 0) problems.push(`${file.name} is empty.`);
      else return true;
      return false;
    });
    const room = MAX_PHOTOS - photos.length;
    if (good.length > room) problems.push(`You can add ${MAX_PHOTOS} photos at most.`);
    const added = good.slice(0, room).map((file): Photo => {
      const preview = URL.createObjectURL(file);
      previews.current.add(preview);
      return { key: preview, file, preview, status: 'chosen', progress: 0 };
    });
    setPhotos([...photos, ...added]);
    setError(problems.join(' ') || undefined);
  };

  const remove = (key: string) => {
    URL.revokeObjectURL(key);
    previews.current.delete(key);
    setPhotos((all) => all.filter((photo) => photo.key !== key));
    setError(undefined);
  };

  const upload = async (complaintId: string, { key, file }: Photo): Promise<boolean> => {
    update(key, { status: 'uploading', progress: 0, error: undefined });
    try {
      const attempt = attempts.current.get(key) ?? (await mediaApi.start(complaintId, file));
      attempts.current.set(key, attempt);
      if (!attempt.sent) {
        await mediaApi.send(attempt, file, (progress) => update(key, { progress }));
        attempt.sent = true;
      }
      await mediaApi.confirm(attempt.id);
      update(key, { status: 'done', progress: 100 });
      return true;
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status : undefined;
      const attempt = attempts.current.get(key);
      // Storage refused the form, or the confirmation came too late: only a new one can work
      if ((attempt && !attempt.sent && status) || status === 410) attempts.current.delete(key);
      update(key, {
        status: 'failed',
        error: attempt && !attempt.sent ? 'The upload did not go through.' : getErrorMessage(err),
      });
      return false;
    }
  };

  /** Uploads what is not uploaded yet. True when every photo made it. */
  const uploadAll = async (complaintId: string): Promise<boolean> => {
    const open = photos.filter((photo) => photo.status !== 'done');
    return (await Promise.all(open.map((photo) => upload(complaintId, photo)))).every(Boolean);
  };

  return { photos, error, add, remove, uploadAll };
}
