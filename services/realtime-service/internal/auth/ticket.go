package auth

import (
	"fmt"

	"github.com/golang-jwt/jwt/v5"
)

type Ticket struct {
	Sub   string
	OrgID string
}

func VerifySSE(secret, raw string) (Ticket, error) {
	parsed, err := jwt.Parse(raw, func(t *jwt.Token) (any, error) {
		if t.Method != jwt.SigningMethodHS256 {
			return nil, fmt.Errorf("unexpected alg")
		}
		return []byte(secret), nil
	})
	if err != nil || !parsed.Valid {
		return Ticket{}, fmt.Errorf("invalid ticket")
	}
	claims, ok := parsed.Claims.(jwt.MapClaims)
	if !ok {
		return Ticket{}, fmt.Errorf("invalid ticket")
	}
	typ, _ := claims["typ"].(string)
	sub, _ := claims["sub"].(string)
	orgID, _ := claims["orgId"].(string)
	if typ != "sse" || sub == "" || orgID == "" {
		return Ticket{}, fmt.Errorf("invalid ticket")
	}
	return Ticket{Sub: sub, OrgID: orgID}, nil
}
