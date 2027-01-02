#!/usr/bin/env python3
"""A second implementation of what docs/development/encryption.md describes,
to make the examples src/keys/ is tested with (tests/keys-examples.json). Not
part of the app.

    pip install cryptography
    python3 tests/keys-examples.py           # do the kept examples still hold?
    python3 tests/keys-examples.py --write   # writes them, after adding some

An example that is kept may never change: somebody's files are locked that
way. A new format gets examples of its own beside them. Only the messages for
adding a device can change, as they are kept nowhere.

All keys and nonces here are made up and in the open.
"""

import base64
import hashlib
import hmac
import json
import pathlib
import struct
import sys
import zlib

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

FILE = pathlib.Path(__file__).with_name("keys-examples.json")
CHARACTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def fields(*parts):
    parts = [p.encode() if isinstance(p, str) else p for p in parts]
    return b"".join(struct.pack(">I", len(p)) + p for p in parts)


def hkdf(secret, label, length=32, salt=bytes(32)):
    return HKDF(SHA256(), length, salt, label.encode()).derive(secret)


def mac(key, data):
    return hmac.new(key, data, hashlib.sha256).digest()


def box(key, nonce, bound, inside):
    return nonce + AESGCM(key).encrypt(nonce, inside, bound)


class Account:
    def __init__(self, key):
        self.key = key
        self.set = hkdf(key, "faden/key-set/1", 16)
        self.server_proof = hkdf(key, "faden/server-proof/1")
        self.ids = hkdf(key, "faden/item-id/1")
        self.item_keys = hkdf(key, "faden/item-key/1")
        self.proofs = hkdf(key, "faden/recovery-proof/1")

    def id(self, kind, *parts):
        return mac(self.ids, fields(bytes([kind]), *parts))[:16]

    def item_key(self, id, key, nonce):
        bound = fields("faden/item-key/1", self.set, id)
        return b"\x01" + box(self.item_keys, nonce, bound, key)

    def item(self, id, version, key, nonce, inside):
        bound = fields("faden/item/1", self.set, id, struct.pack(">Q", version))
        return b"\x01" + box(key, nonce, bound, inside)

    def recovery(self, recovery_key, number, nonce):
        n = struct.pack(">I", number)
        lock = hkdf(recovery_key, "faden/recovery/1")
        start = b"\x01" + n + box(
            lock, nonce, fields("faden/recovery/1", self.set, n), self.key
        )
        return start + mac(
            self.proofs, fields("faden/recovery-proof/1", self.set, start)
        )


class Pair:
    """A key pair whose secret half is the number `secret`."""

    def __init__(self, secret):
        self.secret = secret
        self.key = ec.derive_private_key(secret, ec.SECP256R1())
        n = self.key.public_key().public_numbers()
        self.x, self.y = n.x.to_bytes(32, "big"), n.y.to_bytes(32, "big")
        self.public = b"\x04" + self.x + self.y

    def jwk(self):
        def text(b):
            return base64.urlsafe_b64encode(b).rstrip(b"=").decode()

        d = text(self.secret.to_bytes(32, "big"))
        return {
            "kty": "EC",
            "crv": "P-256",
            "d": d,
            "x": text(self.x),
            "y": text(self.y),
        }


P = 2**256 - 2**224 + 2**192 + 2**96 - 1
A = -3
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
SUITE = b"CPaceP256_XMD:SHA-256_SSWU_NU_"


def sha256(*parts):
    return hashlib.sha256(b"".join(parts)).digest()


def lengths(*parts):
    """CPace's own way to put parts one after another."""

    def length(n):
        return bytes([n]) if n < 128 else bytes([n % 128 + 128]) + length(n // 128)

    return b"".join(length(len(p)) + p for p in parts)


def root(square):
    y = pow(square, (P + 1) // 4, P)
    return y if y * y % P == square % P else None


def times(secret, x, y):
    """The x of `secret` times a point."""
    point = ec.EllipticCurvePublicNumbers(x, y, ec.SECP256R1()).public_key()
    return ec.derive_private_key(secret, ec.SECP256R1()).exchange(ec.ECDH(), point)


def generator(secret, about, session):
    """RFC 9380, P256_XMD:SHA-256_SSWU_NU_, of CPace's string."""
    zeros = bytes(max(0, 64 - len(lengths(SUITE, secret)) - 1))
    text = lengths(SUITE, secret, zeros, about, session)
    end = SUITE + b"_DST" + bytes([len(SUITE) + 4])
    first = sha256(bytes(64), text, b"\x00\x30\x00", end)
    one = sha256(first, b"\x01", end)
    two = sha256(bytes(a ^ b for a, b in zip(first, one)), b"\x02", end)
    u = int.from_bytes((one + two)[:48], "big") % P
    z = -10
    t = (z * z * pow(u, 4, P) + z * u * u) % P
    x = (
        -B * pow(A, -1, P) * (1 + pow(t, -1, P)) % P
        if t
        else B * pow(z * A, -1, P) % P
    )
    y = root(x**3 + A * x + B)
    if y is None:
        x = z * u * u * x % P
        y = root(x**3 + A * x + B)
    return x, y if y % 2 == u % 2 else P - y


def session_key(session, secret, *said):
    return sha256(lengths(SUITE + b"_ISK", session, secret), *said)


def draft():
    """The examples in draft-irtf-cfrg-cpace-21, B.5: all that isn't worked out
    here is from there, and so is what it has to give."""
    hex = bytes.fromhex
    about = hex("0b415f696e69746961746f720b425f726573706f6e646572")
    session = hex("34b36454cab2e7842c389f7d88ecb7df")
    g = generator(b"Password", about, session)
    point = b"\x04" + b"".join(n.to_bytes(32, "big") for n in g)
    assert point == hex(
        "0439bff2b051701594d3e9c7e93be9213af15db42214dfc4f7ee929a6697f774d7"
        "ba5fb289b982399e4acd281a988bf058ea7ff6d7ff34fdb72157bb464ff4af87"
    )
    first = Pair(0x37574CFBF1B95FF6A8E2D7BE462D4D01E6DDE2618F34F4DE9DF869B24F532C5D)
    second = Pair(0xE5672FC9EB4E721F41D80181EC4C9FD9886668ACC48024D33C82BB102AECBA52)
    shares = [
        hex(
            "04cf55f0a53a1b4c43002e1be8171f42737cf20b7cd6177b901ef962c2e2d486b2"
            "f738263c6da5aa902fe185ae2cda587df8d27a16fc19c32a7b31aab097919736"
        ),
        hex(
            "046f538f9b8eb4e628bcace0fbba7d36fea44e98334d233c22101a2f28eb3afc1a"
            "61b2bd14c0f11b222b5ea34df7756d104e2b5da09c9e8ffa330c150f47e84cef"
        ),
    ]
    for pair, share in zip((first, second), shares):
        assert times(pair.secret, *g) == share[1:33]
    x, y = (int.from_bytes(shares[1][i : i + 32], "big") for i in (1, 33))
    secret = times(first.secret, x, y)
    assert secret == hex(
        "9dd152b687ded1e071cc0625bd1ffff4c4ccd7d77cb4987c7d1e4ecb3a0db812"
    )
    said = [lengths(s, also) for s, also in zip(shares, (b"ADa", b"ADb"))]
    key = session_key(session, secret, *said)
    assert key == hex(
        "d67704f1c69b85736f273e73198a79fe5e4f60cb405e32f708e0aff5fdb5f9db"
    )
    right = "24648eb986c2be0af636455cef0550671d6bcd8aa26e0d72ffa1b1fd12ba4e0f"
    right_y = "78da2b6d2184f31af39e566aef127014b6936c9a37346d10a4ab2514faef58"
    return {
        "secret": b"Password",
        "about": about,
        "session": session,
        "generator": point,
        "pairs": [first.jwk(), second.jwk()],
        "shares": shares,
        "also": [b"ADa", b"ADb"],
        "shared": secret,
        "key": key,
        "times": {
            "pair": Pair(
                0xF012501C091FF9B99A123FFFE571D8BC01E8077EE581362E1BD213990835643B
            ).jwk(),
            "point": "04" + right + right_y + "31",
            "x": "f5a191f078c87c36633b78c701751159d56c59f3fe9105b5720673470f303ab9",
        },
        "refused": {
            "not on the curve": "04" + right + right_y + "57",
            "the neutral element": "00",
        },
        # Ours. The first two are right points, in a notation that isn't taken.
        "refusedHere": {
            "without its y": "03" + right,
            "both notations at once": "07" + right + right_y + "31",
            "zeros": "04" + "00" * 64,
            "an x that isn't below P": "04"
            + P.to_bytes(32, "big").hex()
            + root(B).to_bytes(32, "big").hex(),
            "a byte short": "04" + right + right_y,
            "a byte long": "04" + right + right_y + "3100",
            "nothing": "",
        },
    }


class Pairing:
    """Both sides of adding a device, and the four messages."""

    def __init__(self, account, account_id, digits, session, name, new, old):
        g = generator(digits.encode(), fields("faden/pair/2", account_id), session)

        def share(pair):
            x = int.from_bytes(times(pair.secret, *g), "big")
            y = root(x**3 + A * x + B)
            y = P - y if y % 2 else y
            return x, y, b"\x04" + x.to_bytes(32, "big") + y.to_bytes(32, "big")

        (*new_point, new_share), (*old_point, old_share) = share(new), share(old)
        self.secret = times(new.secret, *old_point)
        assert self.secret == times(old.secret, *new_point)
        first = lengths(new_share, name.encode())
        second = lengths(old_share, account.set)
        key = session_key(session, self.secret, first, second)
        self.session = session
        self.lock = hkdf(key, "faden/pair-key/2")
        self.messages = [
            b"\x02\x01" + session + new_share + name.encode(),
            b"\x02\x02" + account.set + old_share,
            b"\x02\x03" + mac(sha256(b"CPaceMac", session, key), first),
        ]
        self.example = {
            "accountId": account_id,
            "name": name,
            "digits": digits,
            "session": session,
            "newPair": new.jwk(),
            "oldPair": old.jwk(),
        }

    def handover(self, nonce, inside):
        bound = fields("faden/pair-key/2", self.session)
        return b"\x02\x04" + box(self.lock, nonce, bound, inside)


def code(recovery_key):
    check = hashlib.sha256(fields("faden/recovery-check/1", recovery_key)).digest()
    bits = "".join(f"{b:08b}" for b in recovery_key + check)[:140]
    text = "".join(CHARACTERS[int(bits[i : i + 5], 2)] for i in range(0, 140, 5))
    return "-".join(text[i : i + 4] for i in range(0, 28, 4))


def inside(kind, state, parts, packed, count=None):
    head = bytes([kind, state, len(parts) if count is None else count])
    return head + fields(*parts) + packed


# The packed texts as they were first made: another zlib may pack them into
# other bytes, and the locked ones would change with them.
PACKED = {
    "file": (
        "ab56ca4c51b252324e334ab248364cd5354d3131d73549b434d0b54c364ed5354f32"
        "4c3348344b314a353555d2512ac92cc949052af74e2cc82c49cd51305478d43059c1"
        "ade8f09e0ca06c6e6251764a7e791e50816789427962b1425162665e665eba9e522d"
        "00"
    ),
    "empty": (
        "ab56ca4c51b252324e334ab248364cd5354d3131d73549b434d0b54c364ed5354f32"
        "4c3348344b314a353555d2512ac92cc949052a8f294db1304e010ae4261665a7e497"
        "e701c5946a01"
    ),
    "version": (
        "0dcb510e83200c00d0ab2cfd5e975241d11b788c424b42b669c296f961bcfb78ffef"
        "84525f060b0c8553ccce30a89fd0cb4c38e7c1704aae908cca1602dca1d9af7eeabe"
        "c17242d5fe7274ea8d0d532e8cded988512821b167c98e8988fb7b4b7bea7ef407eb"
        "f7d6a46ea60fb8ae3f"
    ),
    "deletion": (
        "ab562a4ecd4b2956b28a564a34d4753252d2514a36568ad5514a2c51b25232323032"
        "d33534d235b2083134b13232b03230d03330308802aa4a492dcb4c4e05aac90cc8c8"
        "cf4bd551084e4c4b2cca54aa0500"
    ),
    "talking deletion": (
        "15cbc10a40401080e157d9e6bc342649fb066e8a13394c0ce6b2ca6e2879779cffef"
        "bf21889f02b87eb0c0111c105291649450d966b92374882922766061924347f98cd6"
        "ebe6c59a8667def52b51aeffada23939989dd5ab5f52785e"
    ),
    "other id": (
        "ab56ca4c51b2524acccb2fc9482d52d251ca4d2cca4ec92fcf030a2ad50200"
    ),
    "list": (
        "8b368c0500"
    ),
    "no JSON": (
        "ab56ca4c51b20200"
    ),
    "mark": (
        "7bbf7b7fb552668a929592719a519245b261aaae698a89b9ae49a2a581ae65b271aa"
        "ae7992619a41a2598a51aaa9a9522d00"
    ),
    "folder list": (
        "8d8e3b0ec2301044ef32b52de27c084949c125508a8dbd164826899c5045be191d17"
        "c35610a241a29bd1cebc9d15767486fd8cf6bce26ad0020203dd785313791e964d8f"
        "3e06630e3babd009ccda8fcea1b5e4660ee25d8fb70fe0e49f8fcb2f4a61f3fea015"
        "cbca94b52ca9c964a30b9675af6c467b9373557dbf59fc9d43f49323cd69ef9f0891"
        "267509c483493d9092c71c5d7801"
    ),
    "empty folder list": (
        "ab564acbcf49492d2a56b28a8ed5512ac8494c4e85b28b53f352c0cc5a00"
    ),
    "no sends": (
        "ab564acbcf49492d2a56b28a8ed5512ac8494c4e05b36b01"
    ),
    "places by name": (
        "ab564acbcf49492d2a56b28a8ed5512ac8494c4e05b2ab6b75948a53f352c0c2b500"
    ),
    "settings": (
        "158d4b0a83301400af226f6de0f949d5ac4b7b836e4a17d13c6be8232949a48878b3"
        "ee7ab1ea76186656209782a5086a05a32d2f57af199444cce145f4be5188d6bb78d6"
        "cbee743b8d930f699853d67b36a0dccc9c43d2e149291b2d53568d65df0e050969ea"
        "46d4ba43d10d1589a62f46d427539294c7eee383d99b2de23133a40d5b47a0a0c4b2"
        "1158092c60cb8175a200ea0e97f0fb4ef0d8b63f"
    ),
    "no settings": (
        "ab564acd2b29ca4c2d56b2aaaead0500"
    ),
    "settings as a list": (
        "ab564acd2b29ca4c2d56b28a8ead0500"
    ),
    "words": (
        "4dca410a84300c40d1bb64dd4092b6daf636b589220882032322bdbb339b6196fff3"
        "6e507bafcda040566ec34c15473f198639264c268c2d548ad3a8d9d88303add70bca"
        "0d4232200b4afed6b91ffad989c5c1b2d70d4a24eaeea73cfda940bdf707"
    ),
    "no words": (
        "ab564a492dcb4c4e55b252b24c314c364b3348d435374e4ad5354933b5d0b5483532"
        "d44d364934304d324fb14c353456d2514a49ac2c56b2aaaead0500"
    ),
    "words as a list": (
        "ab564a492dcb4c4e55b252b24c314c364b3348d435374e4ad5354933b5d0b5483532"
        "d44d364934304d324fb14c353456d2514a49ac2c56b28a8ead0500"
    ),
    "another's words": (
        "ab564a492dcb4c4e55b2524acccb2fc9482d52d2514a49ac2c56b2aaaead0500"
    ),
}


def packed(name, text):
    data = bytes.fromhex(PACKED[name])
    assert zlib.decompress(data, -15).decode() == text, name
    return data


def ordered(start, length):
    return bytes((start + i) % 256 for i in range(length))


ACCOUNT_KEY = ordered(0, 32)
ITEM_KEY = ordered(64, 32)
KEY_NONCE = ordered(128, 12)
NONCE = ordered(160, 12)
FILE_ID = "3f2b8c1e-5d47-4a90-9c3e-7b1f0a6d2e55"
VERSION_ID = "c81d4e2e-bcf2-41e6-8a0b-0242ac120002"
DEVICE = "9d1c6f0a-73be-4f58-8e21-c4a05b7d9e13"

TEXTS = {
    "file": '{"id":"%s","title":"Kapitel 1 – Früh","markdown":"It was raining."}'
    % FILE_ID,
    # Half a surrogate pair in the text travels as JSON writes it.
    "empty": '{"id":"%s","title":"\\ud83d","markdown":""}' % FILE_ID,
    "version": '{"file":"%s","revision":{"id":"%s","markdown":"It rained."}}'
    % (FILE_ID, VERSION_ID),
    "deletion": '{"sends":["a1-B2","c3"],"at":"2026-12-28T14:20:00.000Z",'
    '"device":"iPhone, Safari"}',
    "talking deletion": '{"sends":[],"at":"2026-12-28T14:20:00.000Z",'
    '"device":"iPhone, Safari","text":"It was raining."}',
    "other id": '{"id":"another","markdown":""}',
    "list": "[1]",
    "no JSON": '{"id":',
    "mark": '\ufeff{"id":"%s"}' % FILE_ID,
    "folder list": '{"folders":['
    '{"id":"","name":"","parent":"","order":["/f1"],"scroll":false},'
    '{"id":"f1","name":"Früh","parent":"","order":["%s"],"scroll":true}],'
    '"places":[["%s","f1"]],"sends":["a1-B2"]}' % (FILE_ID, FILE_ID),
    "empty folder list": '{"folders":[],"places":[],"sends":[]}',
    "no sends": '{"folders":[],"places":[]}',
    "places by name": '{"folders":[],"places":{},"sends":[]}',
    "settings": '{"entries":{"dailyGoal":500,"keepVersionsDays":90,'
    '"shortcut bold":null,'
    '"target file %s":{"words":80000,"deadline":"2027-03-01"},'
    '"later":["Früh"]}}' % FILE_ID,
    "no settings": '{"entries":{}}',
    "settings as a list": '{"entries":[]}',
    "words": '{"device":"%s","days":{'
    '"2026-12-29":{"words":812,"goal":500},'
    '"2026-12-30":{"words":40}}}' % DEVICE,
    "no words": '{"device":"%s","days":{}}' % DEVICE,
    "words as a list": '{"device":"%s","days":[]}' % DEVICE,
    "another's words": '{"device":"another","days":{}}',
}


def examples():
    a = Account(ACCOUNT_KEY)
    other = Account(ordered(1, 32))
    p = {name: packed(name, text) for name, text in TEXTS.items()}
    file_id = a.id(1, FILE_ID)
    version_id = a.id(2, FILE_ID, VERSION_ID)
    list_id = a.id(3)
    settings_id = a.id(4, "settings")
    words_id = a.id(5, DEVICE)

    def item(kind, deleted, name, version, id=file_id, parts=(FILE_ID,)):
        content = inside(kind, int(deleted), parts, p[name])
        return {
            "parts": list(parts),
            "id": id,
            "deleted": deleted,
            "version": version,
            "packed": p[name],
            "json": TEXTS[name],
            "locked": a.item(id, version, ITEM_KEY, NONCE, content),
        }

    def refused(name, reason, content, where=None):
        locked = a.item(file_id, 7, ITEM_KEY, NONCE, content)
        example = {"name": name, "reason": reason, "locked": locked}
        return {**example, "where": where} if where else example

    def refused_as(id, name, content):
        locked = a.item(id, 7, ITEM_KEY, NONCE, content)
        return {"name": name, "reason": "damaged", "id": id, "locked": locked}

    def refused_list(name, content):
        return refused_as(list_id, name, content)

    def refused_settings(name, content):
        return refused_as(settings_id, name, content)

    def refused_words(name, content):
        return refused_as(words_id, name, content)

    good = p["file"]
    mine = [FILE_ID]
    word = ["settings"]
    device = [DEVICE]
    recovery_key = ordered(200, 16)
    zeros = bytes(3) + ordered(9, 13)
    return {
        "fields": [
            {"of": parts, "bytes": fields(*parts)}
            for parts in ([], [""], ["ab", "c"], ["a", "bc"], ["Früh 😀"])
        ],
        "account": {
            "key": a.key,
            "set": a.set,
            "itemKeys": a.item_keys,
            "proofs": a.proofs,
            "ids": a.ids,
            "serverProof": a.server_proof,
        },
        "otherAccount": other.key,
        "itemKey": {
            "id": file_id,
            "key": ITEM_KEY,
            "nonce": KEY_NONCE,
            "locked": a.item_key(file_id, ITEM_KEY, KEY_NONCE),
        },
        "nonce": NONCE,
        "items": {
            "file": item(1, False, "file", 7),
            "first": item(1, False, "empty", 1),
            "last": item(1, False, "file", 2**53 - 1),
            "version": item(
                2, False, "version", 1, version_id, (FILE_ID, VERSION_ID)
            ),
            "deleted file": item(1, True, "deletion", 8),
            "deleted version": item(
                2, True, "deletion", 2, version_id, (FILE_ID, VERSION_ID)
            ),
            "folder list": item(3, False, "folder list", 4, list_id, ()),
            "empty folder list": item(3, False, "empty folder list", 1, list_id, ()),
            "settings": item(4, False, "settings", 3, settings_id, ("settings",)),
            "no settings": item(4, False, "no settings", 1, settings_id, ("settings",)),
            "words": item(5, False, "words", 9, words_id, (DEVICE,)),
            "no words": item(5, False, "no words", 1, words_id, (DEVICE,)),
        },
        "refusedId": file_id,
        "refusedVersion": 7,
        "refused": [
            refused("nothing in it", "damaged", b""),
            refused("a folder list and no more", "damaged", b"\x03"),
            refused("a later state and no more", "newer-format", b"\x01\x02"),
            refused("a kind and no more", "damaged", b"\x01"),
            refused("no count of parts", "damaged", b"\x01\x00"),
            refused("half a length", "damaged", b"\x01\x00\x01\x00\x00"),
            refused("no kind", "damaged", inside(0, 0, [], good)),
            refused("a folder list for a file", "damaged", inside(3, 0, [], good)),
            refused("a later state", "newer-format", inside(1, 2, mine, good)),
            refused("too many parts", "damaged", inside(1, 0, mine * 2, good)),
            refused("parts missing", "damaged", inside(1, 0, [], b"", 1)),
            refused(
                "a part longer than the rest",
                "damaged",
                b"\x01\x00\x01" + struct.pack(">I", 99) + b"abc",
            ),
            refused("an empty part", "damaged", inside(1, 0, [""], good)),
            refused("too long a part", "damaged", inside(1, 0, ["a" * 1001], good)),
            refused("a part that isn't text", "damaged", inside(1, 0, [b"\xff"], good)),
            refused("another file's", "damaged", inside(1, 0, ["another"], good)),
            refused("another id in it", "damaged", inside(1, 0, mine, p["other id"])),
            refused(
                "a deletion without the mark",
                "damaged",
                inside(1, 0, mine, p["deletion"]),
            ),
            refused("a file with the mark", "damaged", inside(1, 1, mine, good)),
            refused(
                "text in a deletion",
                "damaged",
                inside(1, 1, mine, p["talking deletion"]),
            ),
            refused("a list", "damaged", inside(1, 0, mine, p["list"])),
            refused("no JSON", "damaged", inside(1, 0, mine, p["no JSON"])),
            refused("a byte order mark", "damaged", inside(1, 0, mine, p["mark"])),
            refused("no content", "damaged", inside(1, 0, mine, b"")),
            refused("half a content", "damaged", inside(1, 0, mine, good[:-9])),
            refused("not packed", "damaged", inside(1, 0, mine, b"\xff" * 9)),
            refused(
                "more after the content",
                "damaged",
                inside(1, 0, mine, good + good),
                "browsers",
            ),
            refused("settings and no more", "damaged", b"\x04"),
            refused("settings without their word", "damaged", inside(4, 0, [], good)),
            refused("the last kind", "newer-format", inside(255, 0, [], good)),
            refused(
                "a file's id in a folder list",
                "damaged",
                inside(3, 0, mine, p["folder list"]),
            ),
            refused_list("a deleted folder list", inside(3, 1, [], p["deletion"])),
            refused_list("one marked deleted", inside(3, 1, [], p["folder list"])),
            refused_list(
                "a folder list with a part",
                inside(3, 0, mine, p["folder list"]),
            ),
            refused_list("a file's content as one", inside(3, 0, [], good)),
            refused_list("one without its sends", inside(3, 0, [], p["no sends"])),
            refused_list(
                "one with other places",
                inside(3, 0, [], p["places by name"]),
            ),
            refused_list("a list that isn't one", inside(3, 0, [], p["list"])),
            refused_list("a file for the folder list", inside(1, 0, mine, good)),
            refused("a later kind and no more", "newer-format", b"\x06"),
            refused("a later kind", "newer-format", inside(6, 0, [], good)),
            refused("words and no more", "damaged", b"\x05"),
            refused("settings for a file", "damaged", inside(4, 0, word, p["settings"])),
            refused("words for a file", "damaged", inside(5, 0, device, p["words"])),
            refused(
                "settings of a later state", "newer-format", inside(4, 2, word, good)
            ),
            refused_settings(
                "settings with another word",
                inside(4, 0, ["Settings"], p["settings"]),
            ),
            refused_settings(
                "settings with a part more",
                inside(4, 0, word * 2, p["settings"]),
            ),
            refused_settings("deleted settings", inside(4, 1, word, p["deletion"])),
            refused_settings(
                "settings marked deleted", inside(4, 1, word, p["settings"])
            ),
            refused_settings(
                "settings as a list", inside(4, 0, word, p["settings as a list"])
            ),
            refused_settings("words as settings", inside(4, 0, word, p["words"])),
            refused_settings(
                "words for the settings", inside(5, 0, device, p["words"])
            ),
            refused_words("words without a device", inside(5, 0, [], p["words"])),
            refused_words(
                "words with a part more", inside(5, 0, device * 2, p["words"])
            ),
            refused_words(
                "words of another device", inside(5, 0, ["another"], p["words"])
            ),
            refused_words("deleted words", inside(5, 1, device, p["deletion"])),
            refused_words("words marked deleted", inside(5, 1, device, p["words"])),
            refused_words(
                "words as a list", inside(5, 0, device, p["words as a list"])
            ),
            refused_words("settings as words", inside(5, 0, device, p["settings"])),
            refused_words("a file as words", inside(5, 0, device, good)),
            refused_words(
                "another device's words in it",
                inside(5, 0, device, p["another's words"]),
            ),
        ],
        "codes": [
            {"key": key, "code": code(key)}
            for key in (recovery_key, zeros, bytes(16), b"\xff" * 16)
        ],
        "recovery": {
            "key": recovery_key,
            "nonce": NONCE,
            "code": code(recovery_key),
            "first": a.recovery(recovery_key, 1, NONCE),
            "last": a.recovery(recovery_key, 2**32 - 1, NONCE),
            "otherAccount": other.recovery(recovery_key, 2, NONCE),
        },
    }


def pairing_examples():
    a = Account(ACCOUNT_KEY)

    def pairing(digits="271828", old=11, name="Früh’s iPhone, Safari"):
        session = sha256(b"session")[:16]
        return Pairing(a, b"account-1", digits, session, name, Pair(7), Pair(old))

    def example(p, recovery=3):
        n = struct.pack(">I", recovery)
        return {
            **p.example,
            "recovery": recovery,
            "nonce": NONCE,
            "secret": p.secret,
            "messages": [*p.messages, p.handover(NONCE, a.key + n)],
        }

    # Zeros at the start are easily lost: in the digits, and in the secret.
    secret = next(
        p for i in range(12, 9999) if (p := pairing(old=i)).secret[0] == 0
    )
    p = pairing()
    zero = struct.pack(">I", 0)
    return {
        "pairings": {
            "ordinary": example(p),
            "digits with zeros first": example(pairing("000042")),
            "a secret with a zero first": example(secret, 2**32 - 1),
            # Its length takes two bytes.
            "a long name": example(pairing(name="é" * 100)),
        },
        # Handed over rightly locked in the ordinary pairing, but not right.
        "wrongHandovers": {
            "another account's key": p.handover(
                NONCE, ordered(1, 32) + struct.pack(">I", 3)
            ),
            "no recovery key": p.handover(NONCE, a.key + zero),
            "no number": p.handover(NONCE, a.key),
            "more than a key": p.handover(NONCE, a.key + zero + b"\x00"),
        },
    }


def main():
    text = (
        json.dumps(
            {**examples(), "cpace": draft(), **pairing_examples()},
            default=lambda value: value.hex(),
            ensure_ascii=False,
            indent=2,
        )
        + "\n"
    )
    if "--write" in sys.argv:
        FILE.write_text(text)
    elif json.loads(FILE.read_text()) != json.loads(text):
        sys.exit("The kept examples differ from what this script makes.")
    else:
        print("The kept examples hold.")


if __name__ == "__main__":
    main()
