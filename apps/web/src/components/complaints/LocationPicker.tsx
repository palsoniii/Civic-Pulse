import { useEffect, useRef, useState } from 'react';
import { divIcon, map as createMap, marker as createMarker, tileLayer, type Map, type MapOptions, type Marker } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { LocateFixed, MapPin, Search } from 'lucide-react';
import { placesApi, type Place } from '@/api/places.api';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';

const INDIA: MapOptions = { center: [22, 79], zoom: 4 };
const STREET_ZOOM = 17;

const pin = divIcon({
  className: '',
  html: '<svg width="32" height="40" viewBox="0 0 32 40"><path d="M16 1C8 1 2 7 2 15c0 10 14 24 14 24s14-14 14-24C30 7 24 1 16 1z" fill="#dc2626" stroke="#fff" stroke-width="2"/><circle cx="16" cy="15" r="5" fill="#fff"/></svg>',
  iconSize: [32, 40],
  iconAnchor: [16, 40],
});

interface LocationPickerProps {
  value?: Place;
  error?: string;
  onChange: (place: Place) => void;
}

export function LocationPicker({ value, error, onChange }: LocationPickerProps) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Map>(null);
  const marker = useRef<Marker>(null);
  /** The last place chosen. An address that arrives for an earlier one is dropped. */
  const latest = useRef<Place>(undefined);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Required<Place>[]>([]);
  const [message, setMessage] = useState<string>();
  const [busy, setBusy] = useState<'search' | 'locate'>();

  const choose = async (place: Place) => {
    latest.current = place;
    setResults([]);
    setMessage(undefined);
    onChange(place);
    if (place.address) return;
    const address = await placesApi.addressOf(place).catch(() => undefined);
    if (address && latest.current === place) onChange({ ...place, address });
  };

  // The map keeps its listeners, so they go through this to reach the current `choose`
  const chooseRef = useRef(choose);
  useEffect(() => {
    chooseRef.current = choose;
  });

  useEffect(() => {
    const created = createMap(container.current!, INDIA);
    tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
    }).addTo(created);
    created.on('click', ({ latlng }) => {
      const { lat, lng } = latlng.wrap();
      void chooseRef.current({ lat, lng });
    });
    map.current = created;
    // Such as when the menu opens or closes. Otherwise part of the map stays grey
    const resized = new ResizeObserver(() => created.invalidateSize());
    resized.observe(container.current!);
    return () => {
      resized.disconnect();
      created.remove();
      marker.current = null;
    };
  }, []);

  const lat = value?.lat;
  const lng = value?.lng;
  useEffect(() => {
    if (!map.current || lat === undefined || lng === undefined) return;
    if (marker.current) {
      marker.current.setLatLng([lat, lng]);
    } else {
      const created = createMarker([lat, lng], { icon: pin, draggable: true, keyboard: false }).addTo(map.current);
      created.on('dragend', () => {
        const moved = created.getLatLng().wrap();
        void chooseRef.current({ lat: moved.lat, lng: moved.lng });
      });
      marker.current = created;
    }
  }, [lat, lng]);

  const goTo = (place: Place) => {
    map.current?.setView([place.lat, place.lng], STREET_ZOOM);
    void choose(place);
  };

  const search = async () => {
    const q = query.trim();
    if (!q || busy) return;
    setBusy('search');
    setMessage(undefined);
    try {
      const found = await placesApi.search(q);
      setResults(found);
      if (!found.length) setMessage('Nothing found. Try a street and a city, or tap the place on the map.');
    } catch {
      setResults([]);
      setMessage('The address search is not available right now. Tap the place on the map instead.');
    } finally {
      setBusy(undefined);
    }
  };

  const locate = () => {
    if (!navigator.geolocation) {
      setMessage('Your browser cannot tell your location. Search for the address or tap the map.');
      return;
    }
    setBusy('locate');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setBusy(undefined);
        goTo({ lat: coords.latitude, lng: coords.longitude });
      },
      () => {
        setBusy(undefined);
        setMessage('We could not get your location. Allow it in your browser, search for the address, or tap the map.');
      },
      { enableHighAccuracy: true, timeout: 15_000 }
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Input
            id="complaint-place"
            // Not `required`: a tap on the map is enough
            label="Where is it? *"
            type="search"
            enterKeyHint="search"
            placeholder="Street, area or landmark"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault(); // would submit the complaint
              void search();
            }}
          />
        </div>
        <Button type="button" variant="outline" loading={busy === 'search'} leftIcon={<Search size={14} />} onClick={() => void search()}>
          Search
        </Button>
      </div>

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="self-start"
        loading={busy === 'locate'}
        leftIcon={<LocateFixed size={14} />}
        onClick={locate}
      >
        Use my location
      </Button>

      {results.length > 0 && (
        <ul aria-label="Places found" className="divide-y divide-gray-100 overflow-hidden rounded-lg border border-gray-200">
          {results.map((place) => (
            <li key={`${place.lat},${place.lng}`}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50 focus-visible:bg-primary-50 focus-visible:outline-none"
                onClick={() => goTo(place)}
              >
                {place.address}
              </button>
            </li>
          ))}
        </ul>
      )}
      {message && <p role="status" className="text-xs text-gray-600">{message}</p>}

      {/* isolate: the map's own layers would otherwise cover the menu */}
      <div ref={container} role="region" aria-label="Map" className="isolate h-72 rounded-lg border border-gray-300" />

      <p aria-live="polite" className="flex items-start gap-1.5 text-sm text-gray-700">
        <MapPin size={14} className="mt-0.5 shrink-0" />
        {value ? (value.address ?? 'Place marked on the map') : 'Tap the map to mark the place. You can move the pin afterwards.'}
      </p>
      {error && <p role="alert" className="text-xs text-danger-600">{error}</p>}
    </div>
  );
}
