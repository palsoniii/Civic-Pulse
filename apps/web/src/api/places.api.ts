import axios from 'axios';

export interface Place {
  lat: number;
  lng: number;
  address?: string;
}

/** The API refuses longer ones */
const MAX_ADDRESS = 300;

// OpenStreetMap's address search, through our own server (infra/docker/nginx/default.conf.template).
// Its rules forbid searching while someone types: only ask when they press a button.
const get = async <T>(path: string, params: object) =>
  (await axios.get<T>(`/geo/${path}`, { params: { format: 'jsonv2', ...params }, timeout: 15_000 })).data;

interface Found {
  lat: string;
  lon: string;
  display_name: string;
}

export const placesApi = {
  search: async (q: string): Promise<Required<Place>[]> =>
    (await get<Found[]>('search', { q, limit: 5 })).map((found) => ({
      lat: Number(found.lat),
      lng: Number(found.lon),
      address: found.display_name.slice(0, MAX_ADDRESS),
    })),

  /** Undefined where there is no address, such as at sea */
  addressOf: async ({ lat, lng }: Place): Promise<string | undefined> =>
    (await get<Partial<Found>>('reverse', { lat, lon: lng })).display_name?.slice(0, MAX_ADDRESS),
};
