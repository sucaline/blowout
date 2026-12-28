//! Material 3 HCT color engine (CAM16 hue & chroma + CIE L* tone) and tonal-spot scheme generator.
//! Native Rust implementation replacing `ui/hct.js`.

use serde::Serialize;
use std::f64::consts::PI;

#[inline]
fn rad(deg: f64) -> f64 {
    deg * PI / 180.0
}

#[inline]
fn deg(r: f64) -> f64 {
    r * 180.0 / PI
}

#[inline]
fn sanitize_deg(v: f64) -> f64 {
    let w = v % 360.0;
    if w < 0.0 {
        w + 360.0
    } else {
        w
    }
}

fn linearized(ch: u8) -> f64 {
    let n = f64::from(ch) / 255.0;
    if n <= 0.040449936 {
        (n / 12.92) * 100.0
    } else {
        ((n + 0.055) / 1.055).powf(2.4) * 100.0
    }
}

fn delinearized(c: f64) -> u8 {
    let n = c / 100.0;
    let e = if n <= 0.0031308 {
        n * 12.92
    } else {
        1.055 * n.powf(1.0 / 2.4) - 0.055
    };
    (e * 255.0).round().clamp(0.0, 255.0) as u8
}

fn lstar_from_y(y: f64) -> f64 {
    let ratio = y / 100.0;
    let eps = 216.0 / 24389.0;
    let kappa = 24389.0 / 27.0;
    if ratio <= eps {
        kappa * ratio
    } else {
        116.0 * ratio.cbrt() - 16.0
    }
}

fn y_from_lstar(lstar: f64) -> f64 {
    let eps = 216.0 / 24389.0;
    let kappa = 24389.0 / 27.0;
    let fy = (lstar + 16.0) / 116.0;
    let cubed = fy * fy * fy;
    if cubed > eps {
        cubed * 100.0
    } else {
        (lstar / kappa) * 100.0
    }
}

fn xyz_from_rgb(r8: u8, g8: u8, b8: u8) -> [f64; 3] {
    let r = linearized(r8);
    let g = linearized(g8);
    let b = linearized(b8);
    [
        0.41233895 * r + 0.35762064 * g + 0.18051042 * b,
        0.2126 * r + 0.7152 * g + 0.0722 * b,
        0.01932141 * r + 0.11916382 * g + 0.95034478 * b,
    ]
}

fn rgb_from_xyz(x: f64, y: f64, z: f64) -> [u8; 3] {
    let r = 3.2413774792388685 * x - 1.5376652402851851 * y - 0.49885366846268053 * z;
    let g = -0.9691452513005321 * x + 1.8758853451067872 * y + 0.04156585616912061 * z;
    let b = 0.05562093689691305 * x - 0.20395524564742123 * y + 1.0571799111220335 * z;
    [delinearized(r), delinearized(g), delinearized(b)]
}

fn in_gamut(x: f64, y: f64, z: f64) -> bool {
    let r = 3.2413774792388685 * x - 1.5376652402851851 * y - 0.49885366846268053 * z;
    let g = -0.9691452513005321 * x + 1.8758853451067872 * y + 0.04156585616912061 * z;
    let b = 0.05562093689691305 * x - 0.20395524564742123 * y + 1.0571799111220335 * z;
    let room = 0.05;
    r >= -room && r <= 100.0 + room && g >= -room && g <= 100.0 + room && b >= -room && b <= 100.0 + room
}

struct ViewingConditions {
    n: f64,
    c: f64,
    nc: f64,
    rgb_d: [f64; 3],
    fl: f64,
    z: f64,
    nbb: f64,
    ncb: f64,
    aw: f64,
}

fn default_viewing_conditions() -> ViewingConditions {
    let (wx, wy, wz) = (95.047, 100.0, 108.883);
    let la = (200.0 / PI) * y_from_lstar(50.0) / 100.0;
    let n = y_from_lstar(50.0) / wy;
    let rw = wx * 0.401288 + wy * 0.650173 + wz * -0.051461;
    let gw = wx * -0.250268 + wy * 1.204414 + wz * 0.045854;
    let bw = wx * -0.002079 + wy * 0.048952 + wz * 0.953127;
    let f = 1.0;
    let c = 0.69;
    let d = (f * (1.0 - (1.0 / 3.6) * ((-la - 42.0) / 92.0).exp())).clamp(0.0, 1.0);
    let nc = f;
    let rgb_d = [
        d * (100.0 / rw) + 1.0 - d,
        d * (100.0 / gw) + 1.0 - d,
        d * (100.0 / bw) + 1.0 - d,
    ];
    let k = 1.0 / (5.0 * la + 1.0);
    let k4 = k * k * k * k;
    let k4f = 1.0 - k4;
    let fl = k4 * la + 0.1 * k4f * k4f * (5.0 * la).cbrt();
    let z = 1.48 + n.sqrt();
    let nbb = 0.725 / n.powf(0.2);
    let ncb = nbb;
    let factors = [
        ((fl * rgb_d[0] * rw) / 100.0).powf(0.42),
        ((fl * rgb_d[1] * gw) / 100.0).powf(0.42),
        ((fl * rgb_d[2] * bw) / 100.0).powf(0.42),
    ];
    let adapted = [
        (400.0 * factors[0]) / (factors[0] + 27.13),
        (400.0 * factors[1]) / (factors[1] + 27.13),
        (400.0 * factors[2]) / (factors[2] + 27.13),
    ];
    let aw = ((40.0 * adapted[0] + 20.0 * adapted[1] + adapted[2]) / 20.0) * nbb;
    ViewingConditions {
        n,
        c,
        nc,
        rgb_d,
        fl,
        z,
        nbb,
        ncb,
        aw,
    }
}

struct Cam16 {
    hue: f64,
    chroma: f64,
}

fn cam_from_xyz(v: &ViewingConditions, x: f64, y: f64, z: f64) -> Cam16 {
    let rc = 0.401288 * x + 0.650173 * y - 0.051461 * z;
    let gc = -0.250268 * x + 1.204414 * y + 0.045854 * z;
    let bc = -0.002079 * x + 0.048952 * y + 0.953127 * z;
    let rd = v.rgb_d[0] * rc;
    let gd = v.rgb_d[1] * gc;
    let bd = v.rgb_d[2] * bc;
    let raf = ((v.fl * rd.abs()) / 100.0).powf(0.42);
    let gaf = ((v.fl * gd.abs()) / 100.0).powf(0.42);
    let baf = ((v.fl * bd.abs()) / 100.0).powf(0.42);
    let ra = rd.signum() * (400.0 * raf) / (raf + 27.13);
    let ga = gd.signum() * (400.0 * gaf) / (gaf + 27.13);
    let ba = bd.signum() * (400.0 * baf) / (baf + 27.13);
    let a = (11.0 * ra - 12.0 * ga + ba) / 11.0;
    let b = (ra + ga - 2.0 * ba) / 9.0;
    let u = (20.0 * ra + 20.0 * ga + 21.0 * ba) / 20.0;
    let p2 = (40.0 * ra + 20.0 * ga + ba) / 20.0;
    let hue = sanitize_deg(deg(b.atan2(a)));
    let ac = p2 * v.nbb;
    let j = 100.0 * (ac / v.aw).powf(v.c * v.z);
    let hp = if hue < 20.14 { hue + 360.0 } else { hue };
    let e_hue = 0.25 * ((rad(hp) + 2.0).cos() + 3.8);
    let p1 = (50000.0 / 13.0) * e_hue * v.nc * v.ncb;
    let t = (p1 * a.hypot(b)) / (u + 0.305);
    let alpha = t.powf(0.9) * (1.64 - 0.29_f64.powf(v.n)).powf(0.73);
    let chroma = alpha * (j / 100.0).sqrt();
    Cam16 { hue, chroma }
}

fn xyz_from_cam(v: &ViewingConditions, hue: f64, chroma: f64, j: f64) -> [f64; 3] {
    let alpha = if chroma == 0.0 || j == 0.0 {
        0.0
    } else {
        chroma / (j / 100.0).sqrt()
    };
    let t = (alpha / (1.64 - 0.29_f64.powf(v.n)).powf(0.73)).powf(1.0 / 0.9);
    let h_rad = rad(hue);
    let e_hue = 0.25 * ((h_rad + 2.0).cos() + 3.8);
    let ac = v.aw * (j / 100.0).powf(1.0 / v.c / v.z);
    let p1 = e_hue * (50000.0 / 13.0) * v.nc * v.ncb;
    let p2 = ac / v.nbb;
    let h_sin = h_rad.sin();
    let h_cos = h_rad.cos();
    let gamma = (23.0 * (p2 + 0.305) * t) / (23.0 * p1 + 11.0 * t * h_cos + 108.0 * t * h_sin);
    let a = gamma * h_cos;
    let b = gamma * h_sin;
    let ra = (460.0 * p2 + 451.0 * a + 288.0 * b) / 1403.0;
    let ga = (460.0 * p2 - 891.0 * a - 261.0 * b) / 1403.0;
    let ba = (460.0 * p2 - 220.0 * a - 6300.0 * b) / 1403.0;
    let unadapt = |val: f64| {
        let base = ((27.13 * val.abs()) / (400.0 - val.abs())).max(0.0);
        val.signum() * (100.0 / v.fl) * base.powf(1.0 / 0.42)
    };
    let rf = unadapt(ra) / v.rgb_d[0];
    let gf = unadapt(ga) / v.rgb_d[1];
    let bf = unadapt(ba) / v.rgb_d[2];
    [
        1.86206786 * rf - 1.01125463 * gf + 0.14918677 * bf,
        0.38752654 * rf + 0.62144744 * gf - 0.00897398 * bf,
        -0.0158415 * rf - 0.03412294 * gf + 1.04996444 * bf,
    ]
}

fn rgb_from_lstar(lstar: f64) -> [u8; 3] {
    let c = delinearized(y_from_lstar(lstar));
    [c, c, c]
}

fn lstar_from_rgb(rgb: [u8; 3]) -> f64 {
    lstar_from_y(xyz_from_rgb(rgb[0], rgb[1], rgb[2])[1])
}

fn find_by_j(v: &ViewingConditions, hue: f64, chroma: f64, tone: f64) -> Option<[u8; 3]> {
    let (mut low, mut high) = (0.0, 100.0);
    let mut best_dist = 1000.0;
    let mut best = None;
    while high - low > 0.01 {
        let mid = (low + high) / 2.0;
        let xyz = xyz_from_cam(v, hue, chroma, mid);
        let clipped = rgb_from_xyz(xyz[0], xyz[1], xyz[2]);
        let clipped_tone = lstar_from_rgb(clipped);
        let tone_err = (tone - clipped_tone).abs();
        if tone_err < 0.2 && in_gamut(xyz[0], xyz[1], xyz[2]) {
            let back_xyz = xyz_from_rgb(clipped[0], clipped[1], clipped[2]);
            let back = cam_from_xyz(v, back_xyz[0], back_xyz[1], back_xyz[2]);
            let hue_err = (sanitize_deg(back.hue - hue + 180.0) - 180.0).abs();
            let chroma_err = (back.chroma - chroma).abs();
            let dist = tone_err + chroma_err * 0.1 + hue_err * 0.05;
            if dist < best_dist && chroma_err < 1.0 {
                best_dist = dist;
                best = Some(clipped);
            }
        }
        if clipped_tone < tone {
            low = mid;
        } else {
            high = mid;
        }
    }
    best
}

pub fn hex_from_rgb(rgb: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb[0], rgb[1], rgb[2])
}

pub fn rgb_from_hex(hex: &str) -> [u8; 3] {
    let clean = hex.trim().trim_start_matches('#');
    let full = if clean.len() == 3 {
        clean.chars().flat_map(|c| [c, c]).collect::<String>()
    } else {
        format!("{clean:0<6}")[..6].to_string()
    };
    match u32::from_str_radix(&full, 16) {
        Ok(n) => [((n >> 16) & 0xff) as u8, ((n >> 8) & 0xff) as u8, (n & 0xff) as u8],
        Err(_) => [104, 151, 148],
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Hct {
    pub hue: f64,
    pub chroma: f64,
    pub tone: f64,
}

pub fn hct_from_hex(hex: &str) -> Hct {
    let v = default_viewing_conditions();
    let rgb = rgb_from_hex(hex);
    let xyz = xyz_from_rgb(rgb[0], rgb[1], rgb[2]);
    let cam = cam_from_xyz(&v, xyz[0], xyz[1], xyz[2]);
    Hct {
        hue: cam.hue,
        chroma: cam.chroma,
        tone: lstar_from_y(xyz[1]),
    }
}

pub fn hct_to_rgb(hue: f64, chroma: f64, tone: f64) -> [u8; 3] {
    let tone = tone.clamp(0.0, 100.0);
    if chroma < 0.0001 || tone < 0.0001 || tone > 99.9999 {
        return rgb_from_lstar(tone);
    }
    let v = default_viewing_conditions();
    let hue = sanitize_deg(hue);
    let (mut low, mut high, mut mid) = (0.0, chroma, chroma);
    let mut answer = None;
    while high - low >= 0.4 {
        if let Some(candidate) = find_by_j(&v, hue, mid, tone) {
            answer = Some(candidate);
            low = mid;
        } else {
            high = mid;
        }
        mid = (low + high) / 2.0;
    }
    answer.unwrap_or_else(|| rgb_from_lstar(tone))
}

pub fn hct_to_hex(hue: f64, chroma: f64, tone: f64) -> String {
    hex_from_rgb(hct_to_rgb(hue, chroma, tone))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialScheme {
    pub primary: String,
    pub on_primary: String,
    pub primary_container: String,
    pub on_primary_container: String,
    pub secondary: String,
    pub on_secondary: String,
    pub secondary_container: String,
    pub on_secondary_container: String,
    pub tertiary: String,
    pub on_tertiary: String,
    pub tertiary_container: String,
    pub on_tertiary_container: String,
    pub error: String,
    pub on_error: String,
    pub error_container: String,
    pub on_error_container: String,
    pub surface: String,
    pub on_surface: String,
    pub surface_variant: String,
    pub on_surface_variant: String,
    pub outline: String,
    pub outline_variant: String,
    pub surface_container_lowest: String,
    pub surface_container_low: String,
    pub surface_container: String,
    pub surface_container_high: String,
    pub surface_container_highest: String,
    pub inverse_surface: String,
    pub inverse_on_surface: String,
    pub inverse_primary: String,
    /// Precomputed 4-stop RGB (0..1) shader palette derived from the same HCT seed.
    pub shader_stops: [f32; 12],
}

pub fn material_scheme(seed_hex: &str, dark: bool) -> MaterialScheme {
    let seed = hct_from_hex(seed_hex);
    let p = |t: f64| hct_to_hex(seed.hue, seed.chroma.max(48.0), t);
    let s = |t: f64| hct_to_hex(seed.hue, 16.0, t);
    let te = |t: f64| hct_to_hex(sanitize_deg(seed.hue + 60.0), 24.0, t);
    let n = |t: f64| hct_to_hex(seed.hue, 6.0, t);
    let nv = |t: f64| hct_to_hex(seed.hue, 8.0, t);
    let e = |t: f64| hct_to_hex(25.0, 84.0, t);

    let c_sh = seed.chroma.max(44.0);
    let h2 = sanitize_deg(seed.hue + 52.0);
    let stops = [
        hct_to_rgb(seed.hue, 12.0, 6.0),
        hct_to_rgb(seed.hue, c_sh * 0.72, 16.0),
        hct_to_rgb(h2, c_sh * 0.88, 30.0),
        hct_to_rgb(seed.hue, c_sh, 46.0),
    ];
    let mut shader_stops = [0.0_f32; 12];
    for (i, rgb) in stops.iter().enumerate() {
        shader_stops[i * 3] = f32::from(rgb[0]) / 255.0;
        shader_stops[i * 3 + 1] = f32::from(rgb[1]) / 255.0;
        shader_stops[i * 3 + 2] = f32::from(rgb[2]) / 255.0;
    }

    if dark {
        MaterialScheme {
            primary: p(80.0),
            on_primary: p(20.0),
            primary_container: p(30.0),
            on_primary_container: p(90.0),
            secondary: s(80.0),
            on_secondary: s(20.0),
            secondary_container: s(30.0),
            on_secondary_container: s(90.0),
            tertiary: te(80.0),
            on_tertiary: te(20.0),
            tertiary_container: te(30.0),
            on_tertiary_container: te(90.0),
            error: e(80.0),
            on_error: e(20.0),
            error_container: e(30.0),
            on_error_container: e(90.0),
            surface: n(6.0),
            on_surface: n(90.0),
            surface_variant: nv(30.0),
            on_surface_variant: nv(80.0),
            outline: nv(60.0),
            outline_variant: nv(30.0),
            surface_container_lowest: n(4.0),
            surface_container_low: n(10.0),
            surface_container: n(12.0),
            surface_container_high: n(17.0),
            surface_container_highest: n(22.0),
            inverse_surface: n(90.0),
            inverse_on_surface: n(20.0),
            inverse_primary: p(40.0),
            shader_stops,
        }
    } else {
        MaterialScheme {
            primary: p(40.0),
            on_primary: p(100.0),
            primary_container: p(90.0),
            on_primary_container: p(10.0),
            secondary: s(40.0),
            on_secondary: s(100.0),
            secondary_container: s(90.0),
            on_secondary_container: s(10.0),
            tertiary: te(40.0),
            on_tertiary: te(100.0),
            tertiary_container: te(90.0),
            on_tertiary_container: te(10.0),
            error: e(40.0),
            on_error: e(100.0),
            error_container: e(90.0),
            on_error_container: e(10.0),
            surface: n(98.0),
            on_surface: n(10.0),
            surface_variant: nv(90.0),
            on_surface_variant: nv(30.0),
            outline: nv(50.0),
            outline_variant: nv(80.0),
            surface_container_lowest: n(100.0),
            surface_container_low: n(96.0),
            surface_container: n(94.0),
            surface_container_high: n(92.0),
            surface_container_highest: n(90.0),
            inverse_surface: n(20.0),
            inverse_on_surface: n(95.0),
            inverse_primary: p(80.0),
            shader_stops,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dark_and_light_schemes_have_expected_polarity() {
        let dark = material_scheme("#e9a0a0", true);
        let light = material_scheme("#e9a0a0", false);
        assert!(dark.surface.starts_with('#') && dark.surface.len() == 7);
        assert!(light.surface.starts_with('#') && light.surface.len() == 7);
        let dark_surf = rgb_from_hex(&dark.surface);
        let light_surf = rgb_from_hex(&light.surface);
        assert!(dark_surf[0] < 40 && light_surf[0] > 230);
    }

    #[test]
    fn shader_stops_are_normalized() {
        let s = material_scheme("#6496f0", true);
        assert!(s.shader_stops.iter().all(|&v| (0.0..=1.0).contains(&v)));
    }
}
