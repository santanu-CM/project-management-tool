package policy

import (
	"encoding/json"
	"fmt"
	"os"
)

var AllowList = []string{
	"task_assigned",
	"task_updated",
	"comment_added",
	"due_date_reminder",
	"discussion_message_added",
	"discussion_notify",
	"proof_annotation_changed",
	"proof_file_uploaded",
	"discussion_proof_annotation_changed",
	"discussion_proof_file_uploaded",
}

func LoadNeverBroadcast(path string) ([]string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var names []string
	if err := json.Unmarshal(raw, &names); err != nil {
		return nil, err
	}
	return names, nil
}

func Overlap(allow, never []string) []string {
	neverSet := map[string]struct{}{}
	for _, n := range never {
		neverSet[n] = struct{}{}
	}
	var hit []string
	for _, a := range allow {
		if _, ok := neverSet[a]; ok {
			hit = append(hit, a)
		}
	}
	return hit
}

func MustNoOverlap(allow, never []string) error {
	hit := Overlap(allow, never)
	if len(hit) > 0 {
		return fmt.Errorf("allow-list overlaps NEVER_BROADCAST_TO_REALTIME: %v", hit)
	}
	return nil
}
