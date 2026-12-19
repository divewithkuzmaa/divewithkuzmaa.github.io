const encoder = new TextEncoder();

const ITERATIONS = 100000;
const SALT_BYTES = 32;
const HASH_BITS = 256;
const ALGORITHM = "pbkdf2-sha256-hmac-v2";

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

async function deriveHash(password, salt, pepper) {
    if (
        typeof pepper !== "string" ||
        !/^[a-f0-9]{64}$/.test(pepper)
    ) {
        throw new Error("Invalid pepper configuration");
    }

    const hmacKey = await crypto.subtle.importKey(
        "raw",
        fromHex(pepper),
        {
            name: "HMAC",
            hash: "SHA-256"
        },
        false,
        ["sign"]
    );

    const protectedPassword =
        await crypto.subtle.sign(
            "HMAC",
            hmacKey,
            encoder.encode(password)
        );

    const key = await crypto.subtle.importKey(
        "raw",
        protectedPassword,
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

export async function hashPassword(password, pepper) {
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

    const hash = await deriveHash(
        password,
        salt,
        pepper
    );

    return [
        ALGORITHM,
        ITERATIONS,
        toHex(salt),
        toHex(hash)
    ].join("$");
}

export async function verifyPassword(
    password,
    stored,
    pepper
) {
    if (
        typeof password !== "string" ||
        password.length < 1 ||
        password.length > 128 ||
        typeof stored !== "string"
    ) {
        return false;
    }

    const parts = stored.split("$");

    if (parts.length !== 4) return false;

    const [algorithm, iterations, salt, hash] = parts;

    if (
        algorithm !== ALGORITHM ||
        iterations !== String(ITERATIONS) ||
        !/^[a-f0-9]{64}$/.test(salt) ||
        !/^[a-f0-9]{64}$/.test(hash)
    ) {
        return false;
    }

    const actual = new Uint8Array(
        await deriveHash(
            password,
            fromHex(salt),
            pepper
        )
    );

    const expected = fromHex(hash);

    let difference = 0;

    for (let i = 0; i < expected.length; i++) {
        difference |= actual[i] ^ expected[i];
    }

    return difference === 0;
}
