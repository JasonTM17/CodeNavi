package contract

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"
)

// Service authentication (Phase 46): short-lived HMAC-SHA256 service token
// bound to workerId + profileAllowlist. Workers never touch business DBs.
const (
	MaxServiceTokenTTL    = 5 * time.Minute
	serviceTokenClockSkew = 30 * time.Second
)

var (
	ErrAuthTokenMalformed      = errors.New("service token malformed")
	ErrAuthBadSignature        = errors.New("service token signature mismatch")
	ErrAuthTokenExpired        = errors.New("service token expired")
	ErrAuthTokenNotYetValid    = errors.New("service token not yet valid or excessive TTL")
	ErrAuthWorkerMismatch      = errors.New("service token workerId mismatch")
	ErrAuthProfileNotAllowed   = errors.New("profile not in token profileAllowlist")
	ErrAuthProfileNotCertified = errors.New("profile not certified on this host")
)

// ServiceTokenClaims is the canonical signed payload. ProfileAllowlist is
// sorted lexicographically before signing so encoding is deterministic.
type ServiceTokenClaims struct {
	WorkerID         string   `json:"workerId"`
	ProfileAllowlist []string `json:"profileAllowlist"`
	IssuedAtUnix     int64    `json:"iat"`
	ExpiresAtUnix    int64    `json:"exp"`
}

func (c ServiceTokenClaims) canonical() ServiceTokenClaims {
	cpy := c
	cpy.ProfileAllowlist = append([]string(nil), c.ProfileAllowlist...)
	sort.Strings(cpy.ProfileAllowlist)
	return cpy
}

func (c ServiceTokenClaims) allowsProfile(profile string) bool {
	for _, p := range c.ProfileAllowlist {
		if p == profile {
			return true
		}
	}
	return false
}

// SignServiceToken creates base64url(payload).base64url(HMAC-SHA256).
func SignServiceToken(claims ServiceTokenClaims, secret []byte) (string, error) {
	if len(secret) < 16 {
		return "", errors.New("service token secret must be at least 16 bytes")
	}
	if strings.TrimSpace(claims.WorkerID) == "" || len(claims.ProfileAllowlist) == 0 {
		return "", errors.New("service token requires workerId and non-empty profileAllowlist")
	}
	if claims.ExpiresAtUnix <= claims.IssuedAtUnix || claims.ExpiresAtUnix-claims.IssuedAtUnix > int64(MaxServiceTokenTTL/time.Second) {
		return "", errors.New("service token TTL must be positive and <= 5 minutes")
	}
	c := claims.canonical()
	payload, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	part := base64.RawURLEncoding.EncodeToString(payload)
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(part))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return part + "." + sig, nil
}

// VerifyServiceToken verifies HMAC signature in constant time (hmac.Equal),
// expiry, max TTL, workerId binding, profileAllowlist membership and host
// profile certification.
func VerifyServiceToken(
	token string,
	secret []byte,
	now time.Time,
	expectedWorkerID string,
	requiredProfile string,
	hostCertifiedProfiles []string,
) (ServiceTokenClaims, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return ServiceTokenClaims{}, ErrAuthTokenMalformed
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return ServiceTokenClaims{}, ErrAuthTokenMalformed
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(parts[0]))
	expectedSig := mac.Sum(nil)
	if !hmac.Equal(expectedSig, sig) {
		return ServiceTokenClaims{}, ErrAuthBadSignature
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return ServiceTokenClaims{}, ErrAuthTokenMalformed
	}
	var claims ServiceTokenClaims
	if err := json.Unmarshal(payload, &claims); err != nil {
		return ServiceTokenClaims{}, ErrAuthTokenMalformed
	}
	if claims.WorkerID == "" || len(claims.ProfileAllowlist) == 0 {
		return ServiceTokenClaims{}, ErrAuthTokenMalformed
	}
	nowSec := now.Unix()
	if nowSec >= claims.ExpiresAtUnix {
		return ServiceTokenClaims{}, ErrAuthTokenExpired
	}
	if claims.ExpiresAtUnix-claims.IssuedAtUnix > int64(MaxServiceTokenTTL/time.Second) ||
		nowSec < claims.IssuedAtUnix-int64(serviceTokenClockSkew/time.Second) {
		return ServiceTokenClaims{}, ErrAuthTokenNotYetValid
	}
	if claims.WorkerID != expectedWorkerID {
		return ServiceTokenClaims{}, ErrAuthWorkerMismatch
	}
	if requiredProfile == "" || !claims.allowsProfile(requiredProfile) {
		return ServiceTokenClaims{}, ErrAuthProfileNotAllowed
	}
	certified := false
	for _, cp := range hostCertifiedProfiles {
		if cp == requiredProfile {
			certified = true
			break
		}
	}
	if !certified {
		return ServiceTokenClaims{}, ErrAuthProfileNotCertified
	}
	return claims, nil
}
