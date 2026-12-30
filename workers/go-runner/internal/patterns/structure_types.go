package patterns

import (
	"encoding/json"
	"strings"
)

// DriverSnippet accepts either a plain string (python/javascript driver) or a
// {decl, body} object (cpp/java driver/harness) from the clean pattern contract.
type DriverSnippet struct {
	Decl string `json:"decl"`
	Body string `json:"body"`
}

func (d *DriverSnippet) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "\"") {
		var s string
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		d.Decl = ""
		d.Body = s
		return nil
	}
	var obj struct {
		Decl string `json:"decl"`
		Body string `json:"body"`
	}
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	d.Decl = obj.Decl
	d.Body = obj.Body
	return nil
}

// Alternatives is a required declaration entry that can be a single class name
// or an array of alternative names.
type Alternatives []string

func (a *Alternatives) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "[") {
		var list []string
		if err := json.Unmarshal(data, &list); err != nil {
			return err
		}
		*a = list
		return nil
	}
	var one string
	if err := json.Unmarshal(data, &one); err != nil {
		return err
	}
	*a = []string{one}
	return nil
}

// MethodRequirement is either a bare method name or {name, owner}.
type MethodRequirement struct {
	Name  string `json:"name"`
	Owner string `json:"owner"`
}

func (m *MethodRequirement) UnmarshalJSON(data []byte) error {
	trimmed := strings.TrimSpace(string(data))
	if strings.HasPrefix(trimmed, "\"") {
		var s string
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		m.Name = s
		m.Owner = ""
		return nil
	}
	var obj struct {
		Name  string `json:"name"`
		Owner string `json:"owner"`
	}
	if err := json.Unmarshal(data, &obj); err != nil {
		return err
	}
	m.Name = obj.Name
	m.Owner = obj.Owner
	return nil
}

type SubclassRequirement struct {
	Base  string `json:"base"`
	Count int    `json:"count"`
}

type StructuralRule struct {
	ID                   string               `json:"id"`
	Kind                 string               `json:"kind"`
	Description          string               `json:"description"`
	ReasonCode           string               `json:"reasonCode"`
	Classes              []Alternatives       `json:"classes"`
	AbstractOrInterface  []Alternatives       `json:"abstractOrInterface"`
	Methods              []MethodRequirement  `json:"methods"`
	MinInterfaces        *int                 `json:"minInterfaces"`
	MinClasses           *int                 `json:"minClasses"`
	Targets              []string             `json:"targets"`
	ExcludeTargets       []string             `json:"excludeTargets"`
	Discriminators       []string             `json:"discriminators"`
	ForbidInstanceof     *bool                `json:"forbidInstanceof"`
	FromClasses          []string             `json:"fromClasses"`
	FromFunctions        []string             `json:"fromFunctions"`
	ForbiddenConcretes   []string             `json:"forbiddenConcretes"`
	CollaboratorTypes    []string             `json:"collaboratorTypes"`
	DelegatedMethods     []string             `json:"delegatedMethods"`
	RequireFieldOrMember *bool                `json:"requireFieldOrMember"`
	RequirePolymorphic   *bool                `json:"requirePolymorphicCall"`
	MinSubclasses        []SubclassRequirement `json:"minSubclasses"`
	ClassesToCheck       []string             `json:"classesToCheck"`
	RequirePrivateFields *bool                `json:"requirePrivateFields"`
	AllowedPublicFields  []string             `json:"forbiddenPublicFields"`
	RequireAccessors     []string             `json:"requireAccessorsOrMethods"`
}

type PhaseSpec struct {
	Title       json.RawMessage          `json:"title"`
	Description json.RawMessage          `json:"description"`
	TotalCount  int                      `json:"totalCount"`
	Hidden      bool                     `json:"hidden"`
	Driver      map[string]DriverSnippet `json:"driver"`
	Harness     map[string]DriverSnippet `json:"harness"`
}

type DesignPatternSpec struct {
	Version           int                          `json:"version"`
	PatternID         string                       `json:"patternId"`
	PatternName       string                       `json:"patternName"`
	PatternFamily     string                       `json:"patternFamily"`
	StructuralRules   []StructuralRule             `json:"structuralRules"`
	Phases            DesignPatternPhases          `json:"phases"`
	OcpProbeHarnesses map[string]DriverSnippet     `json:"ocpProbeHarnesses"`
}

type DesignPatternPhases struct {
	PhaseA PhaseSpec  `json:"phaseA"`
	PhaseB PhaseSpec  `json:"phaseB"`
	PhaseC *PhaseSpec `json:"phaseC"`
}

type StructuralCheckOutcome struct {
	RuleID     string `json:"ruleId"`
	Kind       string `json:"kind"`
	Passed     bool   `json:"passed"`
	ReasonCode string `json:"reasonCode,omitempty"`
	Message    string `json:"message"`
}

type PatternStaticMetrics struct {
	CyclomaticComplexity int `json:"cyclomaticComplexity"`
	CouplingScore        int `json:"couplingScore"`
	BranchCount          int `json:"branchCount"`
	InterfaceCount       int `json:"interfaceCount"`
	ScoreDelta           int `json:"scoreDelta"`
}

type StructuralAnalysisResult struct {
	Passed       bool                     `json:"passed"`
	ReasonCode   string                   `json:"reasonCode,omitempty"`
	Checks       []StructuralCheckOutcome `json:"checks"`
	Metrics      PatternStaticMetrics     `json:"metrics"`
	StrippedCode string                   `json:"-"`
}

type typeSymbol struct {
	Name           string
	Kind           string
	Bases          []string
	Body           string
	Methods        []string
	IsAbstractLike bool
}

type functionSymbol struct {
	Name string
	Body string
}

type parsedSymbols struct {
	Types          []typeSymbol
	Functions      []functionSymbol
	OutOfLine      map[string][]string
}
