import { ImagePlus, X } from 'lucide-react';
import { MAX_PHOTOS, PHOTO_TYPES } from '@/api/media.api';
import type { Photo } from '@/hooks/usePhotos';

interface PhotoPickerProps {
  photos: Photo[];
  error?: string;
  /** Once the complaint is saved, photos can only be uploaded again */
  locked: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (key: string) => void;
}

export function PhotoPicker({ photos, error, locked, onAdd, onRemove }: PhotoPickerProps) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium text-gray-700">Photos</span>
      <p className="text-xs text-gray-500">
        Up to {MAX_PHOTOS} photos, 10 MB each. We remove the hidden location and camera details. Other citizens can see
        your photos.
      </p>

      {photos.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {photos.map((photo) => (
            <li key={photo.key} className="relative overflow-hidden rounded-xl border border-gray-200 bg-gray-50">
              <img src={photo.preview} alt={photo.file.name} className="h-28 w-full object-cover" />
              {!locked && (
                <button
                  type="button"
                  aria-label={`Remove ${photo.file.name}`}
                  onClick={() => onRemove(photo.key)}
                  className="absolute right-1.5 top-1.5 rounded-full bg-white/90 p-1.5 text-gray-700 shadow hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                >
                  <X size={14} />
                </button>
              )}
              {photo.status === 'uploading' && (
                <progress
                  aria-label={`Uploading ${photo.file.name}`}
                  value={photo.progress}
                  max={100}
                  className="block h-1.5 w-full"
                />
              )}
              {photo.status === 'done' && <p className="px-2 py-1 text-xs text-gray-600">Uploaded</p>}
              {photo.status === 'failed' && <p className="px-2 py-1 text-xs text-danger-600">{photo.error}</p>}
            </li>
          ))}
        </ul>
      )}

      {!locked && photos.length < MAX_PHOTOS && (
        <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-gray-300 px-3 py-4 text-sm text-gray-600 hover:bg-gray-50 focus-within:border-primary-500 focus-within:ring-2 focus-within:ring-primary-100">
          <ImagePlus size={16} /> Add photos
          <input
            id="complaint-photos"
            type="file"
            multiple
            accept={PHOTO_TYPES.join(',')}
            className="sr-only"
            onChange={(event) => {
              onAdd([...(event.target.files ?? [])]);
              event.target.value = ''; // so the same file can be chosen again
            }}
          />
        </label>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger-600">
          {error}
        </p>
      )}
    </div>
  );
}
