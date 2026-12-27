//! Read-only preview probe. A private worker provides the first 64 KiB of a file.
//! No filesystem, network, imports, allocation or decoding of untrusted active content.
#![cfg_attr(target_arch = "wasm32", no_std)]

const CAPACITY: usize = 65_536;
const LINES: usize = 400;
const UNKNOWN: u32 = 0;
const TEXT: u32 = 1;
const IMAGE: u32 = 2;
const PDF: u32 = 3;
const AUDIO: u32 = 4;
const VIDEO: u32 = 5;

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[cfg(target_arch = "wasm32")]
static mut INPUT: [u8; CAPACITY] = [0; CAPACITY];

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn input() -> *mut u8 {
    core::ptr::addr_of_mut!(INPUT).cast()
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn inspect(length: u32) -> u32 {
    if length as usize > CAPACITY {
        return UNKNOWN;
    }
    // SAFETY: the worker writes into the fixed buffer before this synchronous call.
    // There are no imports, threads or callbacks that can mutate INPUT during the scan.
    let bytes = unsafe { core::slice::from_raw_parts(input(), length as usize) };
    probe(bytes)
}

/// Low byte: renderer. Higher bits: complete UTF-8 prefix safe to show as plain text.
fn probe(b: &[u8]) -> u32 {
    if b.starts_with(b"%PDF-") {
        return PDF;
    }
    let riff = b.starts_with(b"RIFF");
    let format = b.get(8..12);
    if b.starts_with(b"\x89PNG\r\n\x1a\n")
        || b.starts_with(b"\xff\xd8\xff")
        || b.starts_with(b"GIF87a")
        || b.starts_with(b"GIF89a")
        || b.starts_with(b"BM") && b.len() >= 54 && b[6..10] == [0; 4]
        || riff && format == Some(b"WEBP")
        || b.get(4..12) == Some(b"ftypavif")
    {
        return IMAGE;
    }
    if b.starts_with(b"ID3")
        || b.starts_with(b"fLaC")
        || b.starts_with(b"OggS")
        || b.get(4..12) == Some(b"ftypM4A ")
        || riff && format == Some(b"WAVE")
        || b.first() == Some(&0xff) && b.get(1).is_some_and(|second| second & 0xe0 == 0xe0)
    {
        return AUDIO;
    }
    if b.get(4..8) == Some(b"ftyp") || b.starts_with(b"\x1aE\xdf\xa3") {
        return VIDEO;
    }

    let mut end = b.len().min(CAPACITY);
    let mut lines = 0;
    for (i, &byte) in b[..end].iter().enumerate() {
        match byte {
            b'\n' => {
                lines += 1;
                if lines == LINES {
                    end = i + 1;
                    break;
                }
            }
            b'\r' | b'\t' => (),
            0..=31 | 127 => return UNKNOWN,
            _ => (),
        }
    }
    let n = match core::str::from_utf8(&b[..end]) {
        Ok(_) => end,
        Err(error) if error.error_len().is_none() && end == CAPACITY => error.valid_up_to(),
        Err(_) => return UNKNOWN,
    };
    TEXT | ((n as u32) << 8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signatures() {
        assert_eq!(probe(b"%PDF-1.7"), PDF);
        assert_eq!(probe(b"\x89PNG\r\n\x1a\n"), IMAGE);
        assert_eq!(probe(b"RIFF....WEBP"), IMAGE);
        assert_eq!(probe(b"RIFF....WAVE"), AUDIO);
        assert_eq!(probe(b"\x00\x00\x00\x18ftypisom"), VIDEO);
        assert_eq!(probe(b"ID3\x04"), AUDIO);
    }

    #[test]
    fn text_only() {
        assert_eq!(probe(b"PK\x03\x04"), UNKNOWN);
        assert_eq!(probe(b"foo\0bar"), UNKNOWN);
        assert_eq!(probe(b"\xfe"), UNKNOWN);
        assert_eq!(probe(b"abc\xef"), UNKNOWN);
        assert_eq!(probe(b""), TEXT);
        assert_eq!(probe(b"<script>"), TEXT | (8 << 8));
        assert_eq!(probe("Ñandú".as_bytes()) >> 8, 7);
    }

    #[test]
    fn no_partial_character_at_the_boundary() {
        let mut bytes = vec![b'x'; CAPACITY - 2];
        bytes.extend_from_slice("🪶".as_bytes());
        assert_eq!(probe(&bytes[..CAPACITY]) >> 8, (CAPACITY - 2) as u32);
        assert_eq!(probe(&[b'\n'; 500]) >> 8, LINES as u32);
    }
}
