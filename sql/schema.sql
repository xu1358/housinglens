BEGIN;

CREATE TABLE public.building (
    building_id BIGINT PRIMARY KEY CHECK (building_id > 0),
    house_number VARCHAR(20),
    street_name VARCHAR(100),
    boro VARCHAR(50) NOT NULL
        CHECK (boro IN ('MANHATTAN', 'BRONX', 'BROOKLYN', 'QUEENS', 'STATEN ISLAND')),
    zip VARCHAR(10) CHECK (zip ~ '^[0-9]{5}$'),
    legal_class_a INTEGER CHECK (legal_class_a >= 0),
    legal_class_b INTEGER CHECK (legal_class_b >= 0),
    record_status VARCHAR(20) NOT NULL
        CHECK (record_status IN ('Active', 'Inactive', 'Pending')),
    lifecycle VARCHAR(30) NOT NULL
        CHECK (lifecycle IN (
            'Building', 'Demolished', 'Land', 'Planned',
            'Undetermined', 'UnderConstruction'
        )),
    latitude DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
    longitude DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
    CONSTRAINT building_coordinate_pair
        CHECK ((latitude IS NULL) = (longitude IS NULL))
);

CREATE TABLE public.complaint (
    complaint_id BIGINT PRIMARY KEY CHECK (complaint_id > 0),
    building_id BIGINT NOT NULL REFERENCES public.building (building_id),
    received_date DATE NOT NULL,
    complaint_status VARCHAR(50) NOT NULL
        CHECK (complaint_status IN ('OPEN', 'CLOSE')),
    complaint_status_date DATE
);

CREATE TABLE public.problem (
    problem_id BIGINT PRIMARY KEY CHECK (problem_id > 0),
    complaint_id BIGINT NOT NULL REFERENCES public.complaint (complaint_id),
    problem_status_date DATE,
    status_description TEXT,
    problem_status VARCHAR(50) NOT NULL
        CHECK (problem_status IN ('OPEN', 'CLOSE')),
    major_category VARCHAR(100),
    minor_category VARCHAR(100),
    problem_duplicate_flag VARCHAR(1) NOT NULL
        CHECK (problem_duplicate_flag IN ('Y', 'N'))
);

CREATE INDEX IF NOT EXISTS idx_problem_complaint
    ON public.problem (complaint_id, problem_duplicate_flag);

CREATE TABLE public.violation (
    violation_id BIGINT PRIMARY KEY CHECK (violation_id > 0),
    building_id BIGINT NOT NULL REFERENCES public.building (building_id),
    violation_class VARCHAR(10) NOT NULL
        CHECK (violation_class IN ('A', 'B', 'C', 'I')),
    inspection_date DATE,
    nov_description TEXT,
    current_status VARCHAR(50),
    current_status_date DATE,
    violation_status VARCHAR(10) NOT NULL
        CHECK (violation_status IN ('Open', 'Close'))
);

CREATE INDEX IF NOT EXISTS idx_violation_bldg 
    ON public.violation (building_id, violation_class, inspection_date);

CREATE INDEX idx_complaint_building_date
    ON public.complaint (building_id, received_date, complaint_id);

CREATE INDEX idx_problem_complaint_category_nodup
    ON public.problem (complaint_id, major_category)
    WHERE problem_duplicate_flag <> 'Y';

-- Q6: Read Class B/C violations by inspection date, including closure status.
CREATE INDEX idx_violation_bc_date_building
    ON public.violation (inspection_date, building_id)
    INCLUDE (violation_status)
    WHERE violation_class IN ('B', 'C');

-- Q9: Group non-duplicate problems by major and minor category.
CREATE INDEX idx_problem_categories_nodup
    ON public.problem (major_category, minor_category)
    WHERE problem_duplicate_flag IS DISTINCT FROM 'Y';


COMMENT ON COLUMN public.building.legal_class_a IS
    'Apartment count. Rates require a non-NULL value greater than zero.';
COMMENT ON COLUMN public.building.legal_class_b IS
    'Class B room count; not added to the apartment-rate denominator.';
COMMENT ON COLUMN public.problem.problem_duplicate_flag IS
    'Source duplicate flag. Keep Y rows, but exclude them from default metrics.';
COMMENT ON COLUMN public.violation.violation_status IS
    'Open/Close status at extraction; separate from the detailed current_status.';

COMMIT;
