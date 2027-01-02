
import sys
import time
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import jwt
import oauth_auth
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from oauth_auth import OAuth2Middleware


app = FastAPI()
app.add_middleware(OAuth2Middleware)


@app.get("/")
def health():
    return {"status": "ok"}


@app.get("/protected")
def protected():
    return {"status": "authorized"}


client = TestClient(app)


def test_root_is_public():
    response = client.get("/")
    assert response.status_code == 200


def test_protected_route_fails_closed_without_configuration(monkeypatch):
    monkeypatch.delenv("OAUTH_ISSUER", raising=False)
    monkeypatch.delenv("OAUTH_AUDIENCE", raising=False)
    monkeypatch.delenv("OAUTH_JWKS_URL", raising=False)

    test_app = FastAPI()
    test_app.add_middleware(OAuth2Middleware)

    @test_app.get("/protected")
    def protected():
        return {"status": "authorized"}

    response = TestClient(test_app).get("/protected")
    assert response.status_code == 503


def test_protected_route_rejects_missing_token_when_configured(monkeypatch):
    monkeypatch.setenv("OAUTH_ISSUER", "https://issuer.example")
    monkeypatch.setenv("OAUTH_AUDIENCE", "ai-service")
    monkeypatch.setenv("OAUTH_JWKS_URL", "https://issuer.example/jwks")

    app2 = FastAPI()
    app2.add_middleware(OAuth2Middleware)

    @app2.get("/protected")
    def protected2():
        return {"status": "authorized"}

    response = TestClient(app2).get("/protected")
    assert response.status_code == 401


def build_jwt_test_app(monkeypatch, scope="ai:access"):
    monkeypatch.setenv("OAUTH_ISSUER", "https://issuer.example")
    monkeypatch.setenv("OAUTH_AUDIENCE", "ai-service")
    monkeypatch.setenv("OAUTH_JWKS_URL", "https://issuer.example/jwks")
    monkeypatch.setenv("OAUTH_REQUIRED_SCOPE", "ai:access")

    trusted_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    public_pem = trusted_key.public_key().public_bytes(
        serialization.Encoding.PEM,
        serialization.PublicFormat.SubjectPublicKeyInfo,
    )

    private_pem = trusted_key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )

    other_private_pem = other_key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )

    class FakeJWKS:
        def __init__(self, *args, **kwargs):
            pass

        def get_signing_key_from_jwt(self, token):
            return SimpleNamespace(key=public_pem)

    monkeypatch.setattr(oauth_auth, "PyJWKClient", FakeJWKS)

    from fastapi import Request

    test_app = FastAPI()
    test_app.add_middleware(oauth_auth.OAuth2Middleware)

    @test_app.get("/protected")
    def protected(request: Request):
        return {
            "status": "authorized",
            "oauth_claims": request.scope.get("state", {}).get("oauth_claims"),
        }
    claims = {
        "iss": "https://issuer.example",
        "aud": "ai-service",
        "exp": int(time.time()) + 300,
        "scope": scope,
        "client_id": "test-client",
        "azp": "test-authorized-party",
    }

    valid_token = jwt.encode(claims, private_pem, algorithm="RS256")
    invalid_signature_token = jwt.encode(
        claims,
        other_private_pem,
        algorithm="RS256",
    )

    return TestClient(test_app), valid_token, invalid_signature_token


def test_valid_jwt_is_accepted(monkeypatch):
    test_client, token, _ = build_jwt_test_app(monkeypatch)

    response = test_client.get(
        "/protected",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200


def test_invalid_jwt_signature_is_rejected(monkeypatch):
    test_client, _, token = build_jwt_test_app(monkeypatch)

    response = test_client.get(
        "/protected",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 401


def test_missing_required_scope_returns_403(monkeypatch):
    test_client, token, _ = build_jwt_test_app(
        monkeypatch,
        scope="profile:read",
    )

    response = test_client.get(
        "/protected",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 403


def test_static_files_require_authentication(monkeypatch, tmp_path):
    from fastapi.staticfiles import StaticFiles

    monkeypatch.setenv("OAUTH_ISSUER", "https://issuer.example")
    monkeypatch.setenv("OAUTH_AUDIENCE", "ai-service")
    monkeypatch.setenv("OAUTH_JWKS_URL", "https://issuer.example/jwks")

    (tmp_path / "sample.mp4").write_bytes(b"test-video")

    test_app = FastAPI()
    test_app.add_middleware(oauth_auth.OAuth2Middleware)
    test_app.mount("/video-stream", StaticFiles(directory=str(tmp_path)))

    response = TestClient(test_app).get("/video-stream/sample.mp4")

    assert response.status_code == 401


def test_verified_client_claims_are_exposed_to_downstream_services(monkeypatch):
    client, token, _ = build_jwt_test_app(monkeypatch)

    response = client.get(
        "/protected",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert response.json()["oauth_claims"] == {
        "client_id": "test-client",
        "azp": "test-authorized-party",
    }
