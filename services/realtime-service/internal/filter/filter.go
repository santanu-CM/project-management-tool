package filter

type Decision string

const (
	Broadcast       Decision = "broadcast"
	NeverBroadcast  Decision = "never_broadcast"
	NotAllowlisted  Decision = "not_allowlisted"
	MissingOrg      Decision = "missing_org"
	Malformed       Decision = "malformed"
)

func Decide(name, orgID string, never, allow []string) Decision {
	for _, n := range never {
		if n == name {
			return NeverBroadcast
		}
	}
	allowed := false
	for _, a := range allow {
		if a == name {
			allowed = true
			break
		}
	}
	if !allowed {
		return NotAllowlisted
	}
	if orgID == "" {
		return MissingOrg
	}
	return Broadcast
}
