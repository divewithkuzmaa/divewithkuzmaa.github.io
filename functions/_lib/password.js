const encoder = new TextEncoder();

const ITERATIONS = 600000;
const SALT_BYTES = 32;
const HASH_BITS = 256;

function toHex(bytes) {
    return Array.from(new Uint8Array(bytes))
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");
}

function fromHex(hex) {
    return Uint8Array.from(
        hex.match(/.{2}/g).map(
            byte => parseInt(byte, 16)
        )
    );
}

async function deriveHash(password, salt) {
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(password),
        "PBKDF2",
        false,
        ["deriveBits"]
    );

    return await crypto.subtle.deriveBits(
        {
            name: "PBKDF2",
            hash: "SHA-256",
            salt,
            iterations: ITERATIONS
        },
        key,
        HASH_BITS
    );
}

export async function hashPassword(password) {
    if (
        typeof password !== "string" ||
        password.length < 15 ||
        password.length > 128
    ) {
        throw new Error("Invalid password length");
    }

    const salt = crypto.getRandomValues(
        new Uint8Array(SALT_BYTES)
    );

    const hash = await deriveHash(password, salt);

    return [
        "pbkdf2-sha256",
        ITERATIONS,
        toHex(salt),
        toHex(hash)
    ].join("$");
}

export async function verifyPassword(password, stored) {
    if (
        typeof password !== "string" ||
        password.length > 128 ||
        typeof stored !== "string"
    ) {
        return false;
    }

    const parts = stored.split("$");

    if (parts.length !== 4) return false;

    const [algorithm, iterations, salt, hash] = parts;

    if (
        algorithm !== "pbkdf2-sha256" ||
        iterations !== String(ITERATIONS) ||
        !/^[a-f0-9]{64}$/.test(salt) ||
        !/^[a-f0-9]{64}$/.test(hash)
    ) {
        return false;
    }

    const actual = new Uint8Array(
        await deriveHash(password, fromHex(salt))
    );

    const expected = fromHex(hash);

    let difference = 0;

    for (let i = 0; i < expected.length; i++) {
        difference |= actual[i] ^ expected[i];
    }

    return difference === 0;
}
