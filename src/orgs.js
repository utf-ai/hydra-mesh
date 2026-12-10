// The ten organisations in the demo. A simulation: the numbers are invented.
//
// gpus          how many GPUs the organisation owns. Fixed: nobody can change it in the demo.
//               One GPU runs one request at a time, so this is also how many requests
//               the organisation can run at once on its own.
// confidential  a confidential node: well protected, so it may run other organisations'
//               confidential requests
// lat, lon      town hall, used to prefer nearby nodes when two are equally free
//
// Map positions for the big screen come from tools/make_map.py (same ids).

export const ORGS = [
  { id: 'amsterdam', name: 'Amsterdam', gpus: 80, confidential: true, lat: 52.3676, lon: 4.9008 },
  { id: 'rotterdam', name: 'Rotterdam', gpus: 60, confidential: true, lat: 51.9225, lon: 4.4792 },
  { id: 'utrecht', name: 'Utrecht', gpus: 50, confidential: true, lat: 52.0907, lon: 5.1214 },
  { id: 'eindhoven', name: 'Eindhoven', gpus: 50, confidential: false, lat: 51.4381, lon: 5.4794 },
  { id: 'groningen', name: 'Groningen', gpus: 40, confidential: true, lat: 53.219, lon: 6.5667 },
  { id: 'zwolle', name: 'Zwolle', gpus: 30, confidential: false, lat: 52.5112, lon: 6.0944 },
  { id: 'maastricht', name: 'Maastricht', gpus: 30, confidential: false, lat: 50.8514, lon: 5.691 },
  { id: 'tilburg', name: 'Tilburg', gpus: 20, confidential: false, lat: 51.5555, lon: 5.0913 },
  { id: 'enschede', name: 'Enschede', gpus: 20, confidential: false, lat: 52.2215, lon: 6.8937 },
  { id: 'middelburg', name: 'Middelburg', gpus: 10, confidential: false, lat: 51.4988, lon: 3.6109 },
];

// The central data centre: today's model, where everything that does not fit goes.
// Not a player: nobody picks it on a phone. A missile attack takes it down in the demo.
export const HUBS = [
  { id: 'datacentre', name: 'Central data centre', gpus: 300, confidential: true, hub: true, lat: 51.955, lon: 6.12 },
];
