/** GET a JSON file. A failed response becomes an error that names the status,
 *  rather than a JSON parse failure on the body of an error page. */
export async function fetchJson<T>(url: string): Promise<T> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
    return res.json() as Promise<T>;
}
