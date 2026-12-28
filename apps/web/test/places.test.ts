import axios from "axios";
import { expect, it, vi } from "vitest";
import { placesApi } from "../src/api/places.api";

const answer = (data: unknown) => vi.spyOn(axios, "get").mockResolvedValueOnce({ data });

it("turns what the address search finds into places the API accepts", async () => {
    answer([{ lat: "19.076", lon: "72.877", display_name: "x".repeat(400) }]);
    expect(await placesApi.search("MG Road")).toEqual([{ lat: 19.076, lng: 72.877, address: "x".repeat(300) }]);
});

it("has no address for a place at sea", async () => {
    const get = answer({ error: "Unable to geocode" });
    expect(await placesApi.addressOf({ lat: 0, lng: 0 })).toBeUndefined();
    expect(get).toHaveBeenCalledWith("/geo/reverse", expect.objectContaining({ params: { format: "jsonv2", lat: 0, lon: 0 } }));
});
