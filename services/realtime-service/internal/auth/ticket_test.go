package auth

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestVerifySSERejectsMissingTypAndOrg(t *testing.T) {
	secret := "s"
	sign := func(claims jwt.MapClaims) string {
		tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
		s, err := tok.SignedString([]byte(secret))
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	_, err := VerifySSE(secret, sign(jwt.MapClaims{
		"sub":   "u1",
		"orgId": "org-a",
		"exp":   time.Now().Add(time.Minute).Unix(),
	}))
	if err == nil {
		t.Fatal("access JWT without typ=sse must fail")
	}
	_, err = VerifySSE(secret, sign(jwt.MapClaims{
		"typ": "sse",
		"sub": "u1",
		"exp": time.Now().Add(time.Minute).Unix(),
	}))
	if err == nil {
		t.Fatal("missing orgId must fail")
	}
	got, err := VerifySSE(secret, sign(jwt.MapClaims{
		"typ":   "sse",
		"sub":   "u1",
		"orgId": "org-a",
		"exp":   time.Now().Add(time.Minute).Unix(),
	}))
	if err != nil || got.OrgID != "org-a" {
		t.Fatalf("valid ticket: %+v %v", got, err)
	}
}
