package metadata

import "testing"

func TestTitleCreditsJoinsJobs(t *testing.T) {
	var c tmdbCredits
	c.Crew = append(c.Crew,
		struct {
			Name        string `json:"name"`
			Job         string `json:"job"`
			ProfilePath string `json:"profile_path"`
		}{Name: "Ana", Job: "Director"},
		struct {
			Name        string `json:"name"`
			Job         string `json:"job"`
			ProfilePath string `json:"profile_path"`
		}{Name: "Ana", Job: "Screenplay"},
		struct {
			Name        string `json:"name"`
			Job         string `json:"job"`
			ProfilePath string `json:"profile_path"`
		}{Name: "Bo", Job: "Gaffer"},
	)
	_, crew := titleCredits(c, []named{{Name: "Cy"}})
	if len(crew) != 2 || crew[0].Role != "Creator" || crew[1].Name != "Ana" || crew[1].Role != "Director, Screenplay" {
		t.Fatalf("crew %+v", crew)
	}
}
