// Heights in centimetres of the seats, floor, parcel shelf and deck lid
// of the B5 on a 5 cm grid mirrored about the centreline. Measured once
// from rebuilt.glb so loose glass comes to rest inside the car.
const rows = [
  "WllZWVZELy8tLS8pLCsqOzw8Ozo6OTQiHBkZLi4uLCooJiUrNUFNWWFiYWNjYmJjZGZkZGNjYmJhYWBg",
  "WllZWVZELy8vLy4rKiclOzs7PTw5OTQiGxkZLi4uLCooJiUrNUFNWWFiYWNjYmJjZGRkZGNjYmJhYWBg",
  "WlpZWVZEMyooKywsLConIzE5PkJIUEoWFRUWLi4uLCooJiUrNUFNWWFiYWNjYmJjZGRkZGNiYmJhYWBg",
  "WlpZWVlQTRQqKywsKykmIyk2PUJJU1lYExQULS4tKyknJSQkM0BNWmFiYWNjYmJjZGRkZGNiYmJhYWBg",
  "WlpbXFxMUEwqKSgnJiUkIyEsNj9IUmdmFBQULS4tKyknJSQkMz5OWmFiYWNjYmJjZGRkZGNiYmFhYGBh",
  "WltdXl5dUVMqKSgnJiUkIyEgNj9IY2tpFBQULS4tKyknJSQkND9OWmxuYWJjYmJjZGRlY2JiYmFhYGBh",
  "WlxdXl9fU1RGKSgnJiUkIyEgNj9IY2tpFBQULS4tKyknJSQkNEBPW2xuYWJjYmJjZGRkY2JiYWFgYGBh",
  "WlxdXl9fU1RHKSgnJiUkIyEgNj9IYmtpFBQVLS4tKyknJSQkNUFPXGxtYWJjYmJkZGRjYmJhYWFgYF9f",
  "WltdXl5eUVMqKSgnJiUkIyEgNT9IUmtqFBQVLS4tKyknJSUkNUJQXG1tYWJjY2RkZGNjYmFhYWBgX19d",
  "WlpbXFxQTEwqKSgnJiUkIyEgNT9HUmtqFBUVLS4tKyonJSUkNkRQXG1tYWJjY2RkZGNiYWFgYGBfX19Q",
  "WVlZWlpHUBYqKSgoJyYlIyEvOEBHUlpZFRUVLS4uKyonJSUkQ0VRXWNhYmJjY2RkY2JhYGBgYF9fX19M",
  "WllZWVhIUBYpLCwsKyonIyE3PUJIUldVFRUVLS4uKyonJSUkO0hVYGJhYmJiY2NjYmFgYGBfX19eXlw4",
  "WVlZWVhTFhYWKywsLConHjA5PUFIXxUVFRUVLi4uLCooJiY2Qk5cYWJhYWFhYWFiYF9eXl5dXV1cXE42",
  "XWBiWVhVFhYWFhYWFhYWFhYWFhYWFhYWFhUWLC0tLCopKTQ9RlBbXl5gYF5eYV9dXVxcXFtbWllXUDYx",
  "WFpaWltYWFdXV1dXV1dXV1ZVVlZWW1ZRWllYV1dXV1dYWVtbXGBgW11dXFtbW1paWVhXVlVUUU03NgAA",
  "U1NUVFRUVVVVVVZWVlZXV1dXV1hYWFhYWFhYWVlYWFhYWFhYWFdXV1ZWVVVUU1JRT01JQzg2NQAAAAAA",
  "TU1NTU5OTk5PT09PT1BQUFBQUVFRUFBQUFBPT09PT05NTEpIR0dHSEhHR0ZGREI/OzUxAAAAAAAAAAAA",
];
const cols = 60, cell = .05, x0 = -.9;
const heights = new Float32Array(cols * rows.length);
rows.forEach((row, j) => {
  const bytes = atob(row);
  for (let i = 0; i < cols; i++) heights[j * cols + i] = bytes.charCodeAt(i) * .01;
});

// Height of the supporting surface under car-space (x, z), or 0 off the car.
function sample(x: number, z: number) {
  const fx = (x - x0) / cell - .5, fz = Math.abs(z) / cell - .5;
  const i = Math.round(fx), j = Math.max(0, Math.round(fz));
  if (i < 0 || i >= cols || j >= rows.length) return 0;
  const h = heights[j * cols + i];
  // Interpolate across gentle slopes only, so seat edges stay sharp.
  const i0 = Math.max(0, Math.min(cols - 2, Math.floor(fx))), j0 = Math.max(0, Math.min(rows.length - 2, Math.floor(fz)));
  const u = Math.min(1, Math.max(0, fx - i0)), v = Math.min(1, Math.max(0, fz - j0));
  const k = j0 * cols + i0;
  const a = heights[k], b = heights[k + 1], c = heights[k + cols], d = heights[k + cols + 1];
  if (Math.max(a, b, c, d) - Math.min(a, b, c, d) > .08) return h;
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

// Resampled once to 2.5 cm so a burst needs a single lookup.
const fine = 2, fcols = cols * fine, frows = rows.length * fine, inv = fine / cell;
const grid = new Float32Array(fcols * frows);
for (let j = 0; j < frows; j++) for (let i = 0; i < fcols; i++)
  grid[j * fcols + i] = sample(x0 + (i + .5) / inv, (j + .5) / inv);

// Height of the supporting surface under car-space (x, z), or 0 off the car.
export function cabinHeight(x: number, z: number) {
  const fx = (x - x0) * inv, fz = (z < 0 ? -z : z) * inv;
  if (fx < 0 || fx >= fcols || fz >= frows) return 0;
  return grid[(fz | 0) * fcols + (fx | 0)];
}
